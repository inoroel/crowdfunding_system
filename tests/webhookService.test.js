const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { createInMemoryDb } = require('./helpers/inMemoryDb');
const { createDbService } = require('../services/dbService');
const { createWebhookService } = require('../services/webhookService');
const { generateTxid } = require('../utils/txid');

function signPayload(payload, secret) {
  return crypto.createHmac('sha256', secret).update(JSON.stringify(payload)).digest('hex');
}

describe('services/webhookService', () => {
  it('rejects missing signature in production or when WEBHOOK_SECRET is set', () => {
    const service = createWebhookService({
      env: { NODE_ENV: 'production', WEBHOOK_SECRET: 'super-secret' }
    });
    assert.equal(service.validateWebhookSignature({ pix: [] }, null), false);
    assert.equal(service.validateWebhookSignature({ pix: [] }, ''), false);
  });

  it('rejects production webhooks when WEBHOOK_SECRET is missing', () => {
    const service = createWebhookService({
      env: { NODE_ENV: 'production' }
    });
    assert.equal(service.validateWebhookSignature({ pix: [] }, 'abc'), false);
  });

  it('handles signature length mismatches without throwing RangeError', () => {
    const service = createWebhookService({
      env: { NODE_ENV: 'production', WEBHOOK_SECRET: 'super-secret' }
    });
    assert.equal(service.validateWebhookSignature({ a: 1 }, 'short'), false);
    assert.equal(service.validateWebhookSignature({ a: 1 }, 'x'.repeat(200)), false);
  });

  it('accepts valid HMAC-SHA256 signatures and extracts webhook payloads', () => {
    const secret = 'my-hmac-secret';
    const service = createWebhookService({
      env: { NODE_ENV: 'production', WEBHOOK_SECRET: secret }
    });
    const txid = generateTxid('palco-01');
    const payload = {
      pix: [{ txid, endToEndId: 'E1234567890', valor: '50.00', horario: '2026-12-20T12:00:00Z' }]
    };

    assert.equal(service.validateWebhookSignature(payload, signPayload(payload, secret)), true);
    const extracted = service.extractWebhookData(payload);
    assert.equal(extracted.txid, txid);
    assert.equal(extracted.endToEndId, 'E1234567890');
    assert.equal(extracted.valor, 50);
    assert.equal(extracted.status, 'CONFIRMADA');
  });

  it('processes concurrent duplicate webhooks idempotently (race-condition test)', async () => {
    const secret = 'race-secret';
    const db = createInMemoryDb();
    const dbService = createDbService({ sql: db.sql, withTransaction: db.withTransaction });
    const webhookService = createWebhookService({
      dbService,
      env: { NODE_ENV: 'production', WEBHOOK_SECRET: secret }
    });

    const txid = generateTxid('race');
    await dbService.saveCobranca({
      txid,
      valor: 75.5,
      status: 'AGUARDANDO',
      campanhaId: 'race',
      chavePix: 'mock@solsticio.local',
      brCode: 'BRCODE',
      expiracao: 3600,
      dadosDoadorTemp: { nome: 'Ana Costa', whatsapp: '5511988887777', anonimo: false }
    });

    const payload = {
      pix: [{ txid, endToEndId: 'E9999999999', valor: '75.50', horario: '2026-12-20T15:00:00Z' }]
    };
    const signature = signPayload(payload, secret);

    const results = await Promise.all([
      webhookService.processWebhook(payload, signature),
      webhookService.processWebhook(payload, signature),
      webhookService.processWebhook(payload, signature)
    ]);

    assert.equal(results.every((r) => r.success), true);

    const state = db.inspect();
    assert.equal(state.transacoes.length, 1);
    assert.equal(state.doadores.size, 1);
    assert.equal(state.cobrancas.get(txid).status, 'CONFIRMADA');
    assert.equal(state.cobrancas.get(txid).dados_doador_temp, null);
  });
});
