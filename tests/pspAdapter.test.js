const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createMockPspAdapter } = require('../services/psp/mockPspAdapter');
const { createItauPspAdapter, validateItauConfig } = require('../services/psp/itauPspAdapter');
const { getPspAdapter, resetMockAdapter } = require('../services/psp/pspInterface');
const { createInMemoryDb } = require('./helpers/inMemoryDb');
const { createDbService } = require('../services/dbService');
const { createWebhookService } = require('../services/webhookService');
const { generateTxid } = require('../utils/txid');

describe('services/psp', () => {
  it('completes an end-to-end mock charge -> payment -> HMAC webhook -> settlement flow', async () => {
    const secret = 'psp-e2e-secret';
    const mockPsp = createMockPspAdapter({ webhookSecret: secret });
    const db = createInMemoryDb();
    const dbService = createDbService({ sql: db.sql, withTransaction: db.withTransaction });
    const webhookService = createWebhookService({
      dbService,
      env: { NODE_ENV: 'production', WEBHOOK_SECRET: secret }
    });

    const txid = generateTxid('e2e');
    const charge = await mockPsp.createCharge(txid, 60, 'Doação E2E', 1800);
    assert.equal(charge.status, 'ATIVA');
    assert.equal(charge.valor, '60.00');
    assert.match(charge.brCode, new RegExp(txid));

    await dbService.saveCobranca({
      txid: charge.txid,
      valor: charge.valor,
      status: 'AGUARDANDO',
      campanhaId: 'e2e',
      chavePix: charge.chave,
      brCode: charge.brCode,
      expiracao: charge.expiracao,
      dadosDoadorTemp: { nome: 'Lucas Melo', whatsapp: '5511933332222', anonimo: false }
    });

    const beforePay = await mockPsp.consultCharge(txid);
    assert.equal(beforePay.status, 'ATIVA');
    assert.equal(beforePay.pagamento, null);

    const { payload, signature, pagamento } = mockPsp.simulatePayment(txid);
    assert.ok(signature);
    assert.ok(pagamento.endToEndId);

    const afterPay = await mockPsp.consultCharge(txid);
    assert.equal(afterPay.status, 'CONCLUIDA');
    assert.equal(afterPay.pagamento.endToEndId, pagamento.endToEndId);

    const webhookResult = await webhookService.processWebhook(payload, signature);
    assert.equal(webhookResult.success, true);
    assert.equal(webhookResult.transacao.status, 'CONFIRMADA');
    assert.equal(db.inspect().doadores.size, 1);
  });

  it('validates Itaú config and fails loudly before manual spec is wired', async () => {
    const emptyCheck = validateItauConfig({});
    assert.equal(emptyCheck.valid, false);
    assert.ok(emptyCheck.missing.includes('ITAU_CLIENT_ID'));
    assert.ok(emptyCheck.missing.includes('ITAU_CERT_PATH'));

    const configuredAdapter = createItauPspAdapter({
      ITAU_CLIENT_ID: 'id',
      ITAU_CLIENT_SECRET: 'secret',
      ITAU_PIX_KEY: 'pix@solsticio.org',
      ITAU_CERT_PATH: './certs/itau.crt',
      ITAU_KEY_PATH: './certs/itau.key'
    });
    assert.equal(configuredAdapter.name, 'itau');
    await assert.rejects(() => configuredAdapter.createCharge(), /official Itaú API manual/);
    await assert.rejects(() => configuredAdapter.consultCharge(), /official Itaú API manual/);
  });

  it('routes PSP adapters via getPspAdapter and rejects unknown providers', () => {
    resetMockAdapter();
    assert.equal(getPspAdapter('mock').name, 'mock');
    assert.equal(getPspAdapter('itau').name, 'itau');
    assert.throws(() => getPspAdapter('unknown-psp'), /Provedor PIX desconhecido/);
  });
});
