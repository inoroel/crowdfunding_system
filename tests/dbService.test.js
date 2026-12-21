const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createInMemoryDb } = require('./helpers/inMemoryDb');
const { createDbService } = require('../services/dbService');
const { generateTxid } = require('../utils/txid');

describe('services/dbService', () => {
  it('stages donor PII until settlement and wipes it after confirmation', async () => {
    const db = createInMemoryDb();
    const dbService = createDbService({ sql: db.sql, withTransaction: db.withTransaction });
    const txid = generateTxid('main');

    await dbService.saveCobranca({
      txid,
      valor: 100,
      status: 'AGUARDANDO',
      campanhaId: 'main',
      chavePix: 'mock@solsticio.local',
      brCode: 'BRCODE',
      expiracao: 3600,
      dadosDoadorTemp: { nome: 'João Pedro', whatsapp: '5511977776666', anonimo: false }
    });

    // Antes da confirmação, nenhum doador deve existir
    assert.equal(db.inspect().doadores.size, 0);
    assert.ok(db.inspect().cobrancas.get(txid).dados_doador_temp);

    const settled = await dbService.processConfirmedTransaction({
      txid,
      endToEndId: 'E000111222',
      valor: 100,
      status: 'CONFIRMADA',
      horario: '2026-12-21T10:00:00Z'
    });

    assert.ok(settled.transacao);
    assert.equal(db.inspect().doadores.size, 1);
    assert.equal(db.inspect().cobrancas.get(txid).dados_doador_temp, null);
    assert.equal(db.inspect().transacoes[0].end_to_end_id, 'E000111222');
  });

  it('rolls back donor creation if transaction insert fails mid-flight', async () => {
    const db = createInMemoryDb({ failOnTransacaoInsert: true });
    const dbService = createDbService({ sql: db.sql, withTransaction: db.withTransaction });
    const txid = generateTxid('fail');

    await dbService.saveCobranca({
      txid,
      valor: 25,
      status: 'AGUARDANDO',
      campanhaId: 'fail',
      chavePix: 'mock@solsticio.local',
      brCode: 'BRCODE',
      expiracao: 3600,
      dadosDoadorTemp: { nome: 'Carla Dias', whatsapp: '5511966665555', anonimo: false }
    });

    const result = await dbService.processConfirmedTransaction({
      txid,
      endToEndId: 'EFAIL0001',
      valor: 25,
      status: 'CONFIRMADA'
    });

    assert.equal(result, null);
    const state = db.inspect();
    assert.equal(state.doadores.size, 0);
    assert.equal(state.transacoes.length, 0);
    assert.equal(state.cobrancas.get(txid).status, 'AGUARDANDO');
    assert.ok(state.cobrancas.get(txid).dados_doador_temp);
  });

  it('expires stale AGUARDANDO charges and purges staged PII without touching active/confirmed ones', async () => {
    const db = createInMemoryDb();
    const dbService = createDbService({ sql: db.sql, withTransaction: db.withTransaction });

    const expiredTxid = generateTxid('exp1');
    const activeTxid = generateTxid('act1');
    const confirmedTxid = generateTxid('cnf1');

    await dbService.saveCobranca({
      txid: expiredTxid,
      valor: 20,
      status: 'AGUARDANDO',
      campanhaId: 'main',
      chavePix: 'mock@solsticio.local',
      brCode: 'BRCODE',
      expiracao: 1,
      dadosDoadorTemp: { nome: 'Expirado', whatsapp: '5511900001111', anonimo: false }
    });

    await dbService.saveCobranca({
      txid: activeTxid,
      valor: 30,
      status: 'AGUARDANDO',
      campanhaId: 'main',
      chavePix: 'mock@solsticio.local',
      brCode: 'BRCODE',
      expiracao: 3600,
      dadosDoadorTemp: { nome: 'Ativo', whatsapp: '5511900002222', anonimo: false }
    });

    await dbService.saveCobranca({
      txid: confirmedTxid,
      valor: 40,
      status: 'AGUARDANDO',
      campanhaId: 'main',
      chavePix: 'mock@solsticio.local',
      brCode: 'BRCODE',
      expiracao: 1,
      dadosDoadorTemp: { nome: 'Pago', whatsapp: '5511900003333', anonimo: false }
    });

    await dbService.processConfirmedTransaction({
      txid: confirmedTxid,
      endToEndId: 'EPAID0001',
      valor: 40,
      status: 'CONFIRMADA'
    });

    const checkAt = new Date(Date.now() + 5000);
    const sweep = await dbService.expireStaleCharges(checkAt);

    assert.equal(sweep.expiredCount, 1);
    assert.deepEqual(sweep.txids, [expiredTxid]);

    const state = db.inspect();
    assert.equal(state.cobrancas.get(expiredTxid).status, 'EXPIRADA');
    assert.equal(state.cobrancas.get(expiredTxid).dados_doador_temp, null);
    assert.equal(state.cobrancas.get(activeTxid).status, 'AGUARDANDO');
    assert.ok(state.cobrancas.get(activeTxid).dados_doador_temp);
    assert.equal(state.cobrancas.get(confirmedTxid).status, 'CONFIRMADA');
  });
});
