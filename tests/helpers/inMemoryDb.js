// Double transacional em memória simulando PostgreSQL (BEGIN/COMMIT/ROLLBACK, FOR UPDATE e UNIQUE 23505)

function clone(obj) {
  return obj === undefined ? undefined : JSON.parse(JSON.stringify(obj));
}

function buildSqlText(strings, values) {
  if (typeof strings === 'string') {
    return { text: strings, params: values };
  }
  const text = strings.reduce((acc, part, idx) => acc + part + (idx < values.length ? `$${idx + 1}` : ''), '');
  return { text, params: values };
}

function normalizeSql(sql) {
  return sql.replace(/\s+/g, ' ').trim();
}

function createInMemoryDb({ failOnTransacaoInsert = false } = {}) {
  let state = {
    cobrancas: new Map(),
    doadores: new Map(),
    transacoes: [],
    campanhas: new Map(),
    nextDoadorId: 1,
    nextTransacaoId: 1
  };

  let txQueue = Promise.resolve();
  const rowLocks = new Map();

  async function acquireRowLock(txid, heldLocks) {
    if (heldLocks.has(txid)) return;
    while (rowLocks.has(txid)) {
      await rowLocks.get(txid);
    }
    let release;
    const lockPromise = new Promise((resolve) => {
      release = resolve;
    });
    rowLocks.set(txid, lockPromise);
    heldLocks.set(txid, release);
  }

  function releaseLocks(heldLocks) {
    for (const [txid, release] of heldLocks.entries()) {
      rowLocks.delete(txid);
      release();
    }
    heldLocks.clear();
  }

  function snapshot() {
    return {
      cobrancas: new Map(Array.from(state.cobrancas.entries()).map(([k, v]) => [k, clone(v)])),
      doadores: new Map(Array.from(state.doadores.entries()).map(([k, v]) => [k, clone(v)])),
      transacoes: state.transacoes.map((t) => clone(t)),
      campanhas: new Map(Array.from(state.campanhas.entries()).map(([k, v]) => [k, clone(v)])),
      nextDoadorId: state.nextDoadorId,
      nextTransacaoId: state.nextTransacaoId
    };
  }

  function restore(snap) {
    state = snap;
  }

  function makeExecutor(heldLocks = new Map(), opts = {}) {
    async function exec(strings, ...values) {
      const { text, params } = buildSqlText(strings, values);
      const q = normalizeSql(text);

      // INSERT INTO cobrancas
      if (q.startsWith('INSERT INTO cobrancas')) {
        const [txid, valor, status, campanha_id, chave_pix, brcode, expiracao, expira_em, dados_doador_temp] = params;
        const now = new Date().toISOString();
        const existing = state.cobrancas.get(txid);
        const row = {
          txid,
          valor: Number(valor),
          status,
          campanha_id: campanha_id || null,
          chave_pix,
          brcode,
          expiracao: Number(expiracao),
          expira_em: expira_em ? new Date(expira_em).toISOString() : null,
          dados_doador_temp: dados_doador_temp ? clone(dados_doador_temp) : null,
          criado_em: existing ? existing.criado_em : now,
          atualizado_em: now
        };
        state.cobrancas.set(txid, row);
        return { rows: [clone(row)] };
      }

      // SELECT * FROM cobrancas WHERE txid = $1 (optional FOR UPDATE)
      if (q.startsWith('SELECT * FROM cobrancas WHERE txid = $1')) {
        const txid = params[0];
        if (q.includes('FOR UPDATE') && opts.inTx) {
          await acquireRowLock(txid, heldLocks);
        }
        const row = state.cobrancas.get(txid);
        return { rows: row ? [clone(row)] : [] };
      }

      // UPDATE cobrancas SET status = 'EXPIRADA' ...
      if (q.includes("SET status = 'EXPIRADA'")) {
        const now = new Date(params[0]).getTime();
        const expired = [];
        for (const row of state.cobrancas.values()) {
          if (row.status === 'AGUARDANDO' && row.expira_em && new Date(row.expira_em).getTime() <= now) {
            row.status = 'EXPIRADA';
            row.dados_doador_temp = null;
            row.atualizado_em = new Date(now).toISOString();
            expired.push({ txid: row.txid });
          }
        }
        return { rows: expired };
      }

      // UPDATE cobrancas SET status = $1, atualizado_em = CURRENT_TIMESTAMP, dados_doador_temp = NULL WHERE txid = $2
      if (q.startsWith('UPDATE cobrancas SET status = $1') && q.includes('dados_doador_temp = NULL')) {
        const [status, txid] = params;
        const row = state.cobrancas.get(txid);
        if (row) {
          row.status = status;
          row.dados_doador_temp = null;
          row.atualizado_em = new Date().toISOString();
        }
        return { rows: [] };
      }

      // UPDATE cobrancas SET status = $1, atualizado_em = CURRENT_TIMESTAMP WHERE txid = $2
      if (q.startsWith('UPDATE cobrancas SET status = $1')) {
        const [status, txid] = params;
        const row = state.cobrancas.get(txid);
        if (row) {
          row.status = status;
          row.atualizado_em = new Date().toISOString();
        }
        return { rows: [] };
      }

      // INSERT INTO doadores (anonimo)
      if (q.startsWith('INSERT INTO doadores (anonimo)')) {
        const id = state.nextDoadorId++;
        const row = {
          id,
          nome: null,
          whatsapp: null,
          anonimo: true,
          criado_em: new Date().toISOString()
        };
        state.doadores.set(id, row);
        return { rows: [clone(row)] };
      }

      // INSERT INTO doadores (nome, whatsapp, anonimo)
      if (q.startsWith('INSERT INTO doadores (nome, whatsapp, anonimo)')) {
        const [nome, whatsapp] = params;
        const id = state.nextDoadorId++;
        const row = {
          id,
          nome,
          whatsapp,
          anonimo: false,
          criado_em: new Date().toISOString()
        };
        state.doadores.set(id, row);
        return { rows: [clone(row)] };
      }

      // SELECT * FROM transacoes WHERE cobranca_txid = $1 AND status = 'CONFIRMADA'
      if (q.startsWith("SELECT * FROM transacoes WHERE cobranca_txid = $1 AND status = 'CONFIRMADA'")) {
        const txid = params[0];
        const found = state.transacoes.filter((t) => t.cobranca_txid === txid && t.status === 'CONFIRMADA');
        return { rows: found.map(clone) };
      }

      // INSERT INTO transacoes
      if (q.startsWith('INSERT INTO transacoes')) {
        if (failOnTransacaoInsert) {
          throw new Error('Simulated DB failure on transacoes insert');
        }
        const [cobranca_txid, doador_id, end_to_end_id, valor, status, confirmado_em, dados_webhook] = params;
        if (
          status === 'CONFIRMADA' &&
          state.transacoes.some((t) => t.cobranca_txid === cobranca_txid && t.status === 'CONFIRMADA')
        ) {
          const err = new Error('duplicate key value violates unique constraint');
          err.code = '23505';
          throw err;
        }
        if (
          end_to_end_id &&
          state.transacoes.some((t) => t.end_to_end_id === end_to_end_id)
        ) {
          const err = new Error('duplicate key value violates unique constraint on end_to_end_id');
          err.code = '23505';
          throw err;
        }
        const now = new Date().toISOString();
        const row = {
          id: state.nextTransacaoId++,
          cobranca_txid,
          doador_id: doador_id || null,
          end_to_end_id: end_to_end_id || null,
          valor: Number(valor),
          status,
          confirmado_em: confirmado_em ? new Date(confirmado_em).toISOString() : now,
          dados_webhook: typeof dados_webhook === 'string' ? JSON.parse(dados_webhook) : clone(dados_webhook),
          criado_em: now
        };
        state.transacoes.push(row);
        return { rows: [clone(row)] };
      }

      // getTransacao join query
      if (q.includes('FROM transacoes t LEFT JOIN cobrancas c')) {
        const txid = params[0];
        const found = state.transacoes
          .filter((t) => t.cobranca_txid === txid)
          .sort((a, b) => b.id - a.id);
        if (found.length === 0) return { rows: [] };
        const t = found[0];
        const c = state.cobrancas.get(t.cobranca_txid);
        const d = t.doador_id ? state.doadores.get(t.doador_id) : null;
        return {
          rows: [
            {
              ...clone(t),
              valor_cobranca: c ? c.valor : null,
              status_cobranca: c ? c.status : null,
              doador_nome: d ? d.nome : null,
              doador_whatsapp: d ? d.whatsapp : null,
              doador_anonimo: d ? d.anonimo : null
            }
          ]
        };
      }

      // INSERT INTO campanhas
      if (q.startsWith('INSERT INTO campanhas')) {
        const [id, titulo, descricao, meta_valor, encerramento_em] = params;
        const now = new Date().toISOString();
        const existing = state.campanhas.get(id);
        const row = {
          id,
          titulo,
          descricao: descricao || null,
          meta_valor: Number(meta_valor),
          ativa: true,
          encerramento_em: encerramento_em ? new Date(encerramento_em).toISOString() : null,
          criado_em: existing ? existing.criado_em : now,
          atualizado_em: now
        };
        state.campanhas.set(id, row);
        return { rows: [clone(row)] };
      }

      // listCampaigns / getCampaignProgress
      if (q.includes('FROM campanhas cp')) {
        const filterId = q.includes('WHERE cp.id = $1') ? params[0] : null;
        const onlyActive = q.includes('WHERE cp.ativa = true');
        const rows = [];
        for (const cp of state.campanhas.values()) {
          if (filterId && cp.id !== filterId) continue;
          if (onlyActive && !cp.ativa) continue;
          const relatedCharges = Array.from(state.cobrancas.values()).filter((cb) => cb.campanha_id === cp.id);
          const chargeIds = new Set(relatedCharges.map((cb) => cb.txid));
          const confirmed = state.transacoes.filter((t) => chargeIds.has(t.cobranca_txid) && t.status === 'CONFIRMADA');
          const totalArrecadado = confirmed.reduce((sum, t) => sum + Number(t.valor), 0);
          const cobrancasPendentes = relatedCharges.filter((cb) => cb.status === 'AGUARDANDO').length;
          rows.push({
            ...clone(cp),
            total_arrecadado: totalArrecadado,
            total_doacoes: confirmed.length,
            cobrancas_pendentes: cobrancasPendentes
          });
        }
        return { rows };
      }

      // getPublicDonorFeed
      if (q.includes('FROM transacoes t INNER JOIN cobrancas cb')) {
        const [campanhaId, limit] = params;
        const matching = state.transacoes
          .filter((t) => {
            if (t.status !== 'CONFIRMADA') return false;
            const cb = state.cobrancas.get(t.cobranca_txid);
            return cb && cb.campanha_id === campanhaId;
          })
          .sort((a, b) => new Date(b.confirmado_em).getTime() - new Date(a.confirmado_em).getTime())
          .slice(0, Number(limit) || 20)
          .map((t) => {
            const d = t.doador_id ? state.doadores.get(t.doador_id) : null;
            return {
              valor: t.valor,
              confirmado_em: t.confirmado_em,
              nome: d ? d.nome : null,
              anonimo: d ? d.anonimo : true
            };
          });
        return { rows: matching };
      }

      throw new Error(`Query não suportada pelo inMemoryDb: ${q}`);
    }

    return exec;
  }

  const sql = makeExecutor();

  async function withTransaction(callback) {
    // Serializa commit/rollback para simular atomicidade ACID em memória
    const run = txQueue.then(async () => {
      const snap = snapshot();
      const heldLocks = new Map();
      const txSql = makeExecutor(heldLocks, { inTx: true });
      try {
        const result = await callback(txSql);
        return result;
      } catch (error) {
        restore(snap);
        throw error;
      } finally {
        releaseLocks(heldLocks);
      }
    });
    txQueue = run.catch(() => {});
    return run;
  }

  return {
    sql,
    withTransaction,
    inspect: () => snapshot()
  };
}

module.exports = { createInMemoryDb };
