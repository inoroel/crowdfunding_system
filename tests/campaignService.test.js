const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createInMemoryDb } = require('./helpers/inMemoryDb');
const { createDbService } = require('../services/dbService');
const { createCampaignService } = require('../services/campaignService');
const { createAdminAuth } = require('../middleware/adminAuth');
const { generateTxid } = require('../utils/txid');

function mockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
  return res;
}

describe('services/campaignService', () => {
  it('aggregates campaign progress and masks sensitive donor data in public feed', async () => {
    const db = createInMemoryDb();
    const dbService = createDbService({ sql: db.sql, withTransaction: db.withTransaction });
    const campaignService = createCampaignService({ sql: db.sql });

    const created = await campaignService.createCampaign({
      id: 'palco-principal',
      titulo: 'Palco Principal 2026',
      descricao: 'Som e iluminação',
      metaValor: 1000
    });
    assert.equal(created.metaValor, 1000);

    const txIdentified = generateTxid('palc');
    const txAnon = generateTxid('palc');
    const txPending = generateTxid('palc');

    await dbService.saveCobranca({
      txid: txIdentified,
      valor: 150,
      status: 'AGUARDANDO',
      campanhaId: 'palco-principal',
      chavePix: 'mock@solsticio.local',
      brCode: 'BRCODE',
      expiracao: 3600,
      dadosDoadorTemp: { nome: 'Marina Alves', whatsapp: '5511955554444', anonimo: false }
    });
    await dbService.processConfirmedTransaction({
      txid: txIdentified,
      endToEndId: 'ECAMP0001',
      valor: 150,
      status: 'CONFIRMADA',
      horario: '2026-12-20T10:00:00Z'
    });

    await dbService.saveCobranca({
      txid: txAnon,
      valor: 100,
      status: 'AGUARDANDO',
      campanhaId: 'palco-principal',
      chavePix: 'mock@solsticio.local',
      brCode: 'BRCODE',
      expiracao: 3600,
      dadosDoadorTemp: { nome: 'Segredo', whatsapp: '5511944443333', anonimo: true }
    });
    await dbService.processConfirmedTransaction({
      txid: txAnon,
      endToEndId: 'ECAMP0002',
      valor: 100,
      status: 'CONFIRMADA',
      horario: '2026-12-20T11:00:00Z'
    });

    await dbService.saveCobranca({
      txid: txPending,
      valor: 500,
      status: 'AGUARDANDO',
      campanhaId: 'palco-principal',
      chavePix: 'mock@solsticio.local',
      brCode: 'BRCODE',
      expiracao: 3600,
      dadosDoadorTemp: null
    });

    const progress = await campaignService.getCampaignProgress('palco-principal');
    assert.equal(progress.totalArrecadado, 250);
    assert.equal(progress.totalDoacoes, 2);
    assert.equal(progress.ticketMedio, 125);
    assert.equal(progress.cobrancasPendentes, 1);
    assert.equal(progress.percentualMeta, 25);

    const feed = await campaignService.getPublicDonorFeed('palco-principal', { limit: 10 });
    assert.equal(feed.length, 2);
    assert.equal(feed[0].doador, 'Apoiador Anônimo');
    assert.equal(feed[0].anonimo, true);
    assert.equal(feed[1].doador, 'Marina Alves');
    assert.equal(feed[1].anonimo, false);

    // Garantia explícita de privacidade (LGPD)
    for (const item of feed) {
      assert.equal('whatsapp' in item, false);
      assert.equal('dados_webhook' in item, false);
      assert.equal('id' in item, false);
    }

    const list = await campaignService.listCampaigns();
    assert.equal(list.length, 1);
    assert.equal(list[0].percentualMeta, 25);
  });
});

describe('middleware/adminAuth', () => {
  it('fails closed with 503 when ADMIN_API_KEY is not configured', () => {
    const auth = createAdminAuth({});
    const res = mockRes();
    let called = false;
    auth({ headers: { authorization: 'Bearer anything' } }, res, () => {
      called = true;
    });
    assert.equal(called, false);
    assert.equal(res.statusCode, 503);
  });

  it('rejects missing, short, long, or mismatched bearer tokens with 401', () => {
    const auth = createAdminAuth({ ADMIN_API_KEY: 'expected-admin-key-123' });
    for (const header of [undefined, 'Basic abc', 'Bearer wrong', 'Bearer short', 'Bearer ' + 'x'.repeat(80)]) {
      const res = mockRes();
      let called = false;
      auth({ headers: header ? { authorization: header } : {} }, res, () => {
        called = true;
      });
      assert.equal(called, false);
      assert.equal(res.statusCode, 401);
    }
  });

  it('calls next() when Bearer token matches ADMIN_API_KEY', () => {
    const auth = createAdminAuth({ ADMIN_API_KEY: 'expected-admin-key-123' });
    const res = mockRes();
    let called = false;
    auth({ headers: { authorization: 'Bearer expected-admin-key-123' } }, res, () => {
      called = true;
    });
    assert.equal(called, true);
    assert.equal(res.statusCode, 200);
  });
});
