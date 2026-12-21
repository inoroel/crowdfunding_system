// Serviço de operações no banco de dados (com suporte a DI para testes e transações SQL reais)

/**
 * Cria o serviço de banco de dados usando o executor `sql` e helper `withTransaction` injetados.
 * @param {{ sql: Function, withTransaction: Function }} deps
 */
function createDbService({ sql, withTransaction }) {
  /**
   * Salva uma cobrança no banco de dados
   * @param {Object} cobranca - Dados da cobrança
   * @returns {Object|null} Cobrança salva ou null em caso de erro
   */
  async function saveCobranca(cobranca) {
    try {
      const {
        txid,
        valor,
        status,
        campanhaId,
        chavePix,
        brCode,
        expiracao,
        dadosDoadorTemp
      } = cobranca;

      const expiracaoSegundos = Number(expiracao) || 3600;
      const expiraEm = new Date(Date.now() + expiracaoSegundos * 1000);

      await sql`
        INSERT INTO cobrancas (txid, valor, status, campanha_id, chave_pix, brcode, expiracao, expira_em, dados_doador_temp)
        VALUES (${txid}, ${valor}, ${status}, ${campanhaId || null}, ${chavePix}, ${brCode}, ${expiracaoSegundos}, ${expiraEm}, ${dadosDoadorTemp})
        ON CONFLICT (txid) DO UPDATE SET
          status = EXCLUDED.status,
          brcode = EXCLUDED.brcode,
          expiracao = EXCLUDED.expiracao,
          expira_em = EXCLUDED.expira_em,
          dados_doador_temp = EXCLUDED.dados_doador_temp,
          atualizado_em = CURRENT_TIMESTAMP
      `;

      console.log(`✅ Cobrança ${txid} salva no banco de dados`);
      return { txid, valor, status, expiraEm };
    } catch (error) {
      console.error('❌ Erro ao salvar cobrança no banco:', error.message);
      return null;
    }
  }

  /**
   * Busca uma cobrança pelo txid
   * @param {string} txid - Identificador da transação
   * @returns {Object|null} Cobrança encontrada ou null
   */
  async function getCobranca(txid) {
    try {
      const result = await sql`
        SELECT * FROM cobrancas WHERE txid = ${txid}
      `;

      return result.rows.length > 0 ? result.rows[0] : null;
    } catch (error) {
      console.error('❌ Erro ao buscar cobrança:', error.message);
      return null;
    }
  }

  /**
   * Atualiza o status de uma cobrança
   * @param {string} txid - Identificador da transação
   * @param {string} status - Novo status
   * @returns {boolean} true se atualizado com sucesso
   */
  async function updateCobrancaStatus(txid, status) {
    try {
      await sql`
        UPDATE cobrancas
        SET status = ${status}, atualizado_em = CURRENT_TIMESTAMP
        WHERE txid = ${txid}
      `;

      console.log(`✅ Status da cobrança ${txid} atualizado para ${status}`);
      return true;
    } catch (error) {
      console.error('❌ Erro ao atualizar status da cobrança:', error.message);
      return false;
    }
  }

  /**
   * Cria um doador (anônimo ou identificado)
   * @param {Object} doadorData - Dados do doador
   * @returns {Object|null} Doador criado ou null
   */
  async function saveDoador(doadorData) {
    try {
      const { nome, whatsapp, anonimo } = doadorData;

      if (anonimo) {
        const result = await sql`
          INSERT INTO doadores (anonimo)
          VALUES (true)
          RETURNING id
        `;
        return { id: result.rows[0].id, anonimo: true };
      }

      const temNome = nome && nome.trim().length > 0;
      const temWhatsapp = whatsapp && whatsapp.trim().length > 0;

      if (!temNome) {
        throw new Error('Doador identificado deve ter nome');
      }

      if (!temWhatsapp) {
        throw new Error('Doador identificado deve ter WhatsApp');
      }

      const result = await sql`
        INSERT INTO doadores (nome, whatsapp, anonimo)
        VALUES (${nome}, ${whatsapp}, false)
        RETURNING id, nome, whatsapp, anonimo
      `;

      console.log(`✅ Doador salvo no banco de dados (ID: ${result.rows[0].id})`);
      return result.rows[0];
    } catch (error) {
      console.error('❌ Erro ao salvar doador:', error.message);
      return null;
    }
  }

  /**
   * Processa uma transação confirmada via webhook dentro de uma transação SQL real.
   * Usa row lock (FOR UPDATE) e trata violação UNIQUE (código 23505) para idempotência forte.
   * Garante que os dados do doador só sejam promovidos após confirmação do pagamento.
   *
   * @param {Object} webhookData - Dados extraídos do webhook
   * @param {Object|null} doadorData - Dados opcionais do doador
   * @returns {Object|null} Transação processada ou null em caso de erro
   */
  async function processConfirmedTransaction(webhookData, doadorData = null) {
    try {
      const { txid, valor, status, endToEndId, horario } = webhookData;

      return await withTransaction(async (tx) => {
        // 1. Trava a linha da cobrança para serializar webhooks concorrentes do mesmo txid
        const cobrancaResult = await tx`
          SELECT * FROM cobrancas WHERE txid = ${txid} FOR UPDATE
        `;

        if (cobrancaResult.rows.length === 0) {
          throw new Error(`Cobrança ${txid} não encontrada`);
        }

        // 2. Verifica se já foi processada (idempotência sob lock)
        const existingTransacao = await tx`
          SELECT * FROM transacoes WHERE cobranca_txid = ${txid} AND status = 'CONFIRMADA'
        `;

        if (existingTransacao.rows.length > 0) {
          console.log(`ℹ️  Transação ${txid} já foi processada anteriormente`);
          return {
            transacao: existingTransacao.rows[0],
            doador: existingTransacao.rows[0].doador_id
              ? { id: existingTransacao.rows[0].doador_id }
              : null,
            idempotent: true
          };
        }

        // 3. Recupera dados temporários do doador armazenados na cobrança
        const dadosDoadorFinal = doadorData || cobrancaResult.rows[0].dados_doador_temp || null;

        // 4. Promove o doador DENTRO da mesma transação (se falhar depois, rollback evita órfãos)
        let doadorId = null;
        if (dadosDoadorFinal) {
          const { nome, whatsapp, anonimo } = dadosDoadorFinal;

          if (anonimo === true || anonimo === undefined || anonimo === null) {
            const doadorResult = await tx`
              INSERT INTO doadores (anonimo)
              VALUES (true)
              RETURNING id
            `;
            doadorId = doadorResult.rows[0].id;
          } else {
            const temNome = nome && nome.trim().length > 0;
            const temWhatsapp = whatsapp && whatsapp.trim().length > 0;

            if (!temNome || !temWhatsapp) {
              console.warn(`⚠️  Doador identificado sem nome ou WhatsApp para txid ${txid}`);
              const doadorResult = await tx`
                INSERT INTO doadores (anonimo)
                VALUES (true)
                RETURNING id
              `;
              doadorId = doadorResult.rows[0].id;
            } else {
              const doadorResult = await tx`
                INSERT INTO doadores (nome, whatsapp, anonimo)
                VALUES (${nome}, ${whatsapp}, false)
                RETURNING id
              `;
              doadorId = doadorResult.rows[0].id;
            }
          }
        }

        // 5. Insere a transação confirmada (com fallback idempotente para constraint UNIQUE 23505)
        let transacaoRow;
        try {
          const transacaoResult = await tx`
            INSERT INTO transacoes (
              cobranca_txid,
              doador_id,
              end_to_end_id,
              valor,
              status,
              confirmado_em,
              dados_webhook
            )
            VALUES (
              ${txid},
              ${doadorId},
              ${endToEndId || null},
              ${valor},
              ${status},
              ${horario ? new Date(horario) : new Date()},
              ${JSON.stringify(webhookData)}
            )
            RETURNING id, cobranca_txid, doador_id, end_to_end_id, valor, status, confirmado_em
          `;
          transacaoRow = transacaoResult.rows[0];
        } catch (insertError) {
          if (insertError && insertError.code === '23505') {
            const fallbackResult = await tx`
              SELECT * FROM transacoes WHERE cobranca_txid = ${txid} AND status = 'CONFIRMADA'
            `;
            if (fallbackResult.rows.length > 0) {
              return {
                transacao: fallbackResult.rows[0],
                doador: fallbackResult.rows[0].doador_id
                  ? { id: fallbackResult.rows[0].doador_id }
                  : null,
                idempotent: true
              };
            }
          }
          throw insertError;
        }

        // 6. Atualiza status da cobrança e limpa PII temporário na mesma transação
        await tx`
          UPDATE cobrancas
          SET status = ${status},
              atualizado_em = CURRENT_TIMESTAMP,
              dados_doador_temp = NULL
          WHERE txid = ${txid}
        `;

        console.log(`✅ Transação ${txid} processada e confirmada no banco de dados`);

        return {
          transacao: transacaoRow,
          doador: doadorId ? { id: doadorId } : null,
          idempotent: false
        };
      });
    } catch (error) {
      console.error('❌ Erro ao processar transação:', error.message);
      return null;
    }
  }

  /**
   * Busca uma transação pelo txid
   * @param {string} txid - Identificador da transação
   * @returns {Object|null} Transação encontrada ou null
   */
  async function getTransacao(txid) {
    try {
      const result = await sql`
        SELECT
          t.*,
          c.valor as valor_cobranca,
          c.status as status_cobranca,
          d.nome as doador_nome,
          d.whatsapp as doador_whatsapp,
          d.anonimo as doador_anonimo
        FROM transacoes t
        LEFT JOIN cobrancas c ON t.cobranca_txid = c.txid
        LEFT JOIN doadores d ON t.doador_id = d.id
        WHERE t.cobranca_txid = ${txid}
        ORDER BY t.criado_em DESC
        LIMIT 1
      `;

      return result.rows.length > 0 ? result.rows[0] : null;
    } catch (error) {
      console.error('❌ Erro ao buscar transação:', error.message);
      return null;
    }
  }

  /**
   * Marca cobranças AGUARDANDO vencidas como EXPIRADA e remove dados temporários de doadores (LGPD).
   * @param {Date} [now=new Date()]
   * @returns {Promise<{ expiredCount: number, txids: string[] }>}
   */
  async function expireStaleCharges(now = new Date()) {
    return withTransaction(async (tx) => {
      const result = await tx`
        UPDATE cobrancas
        SET status = 'EXPIRADA',
            dados_doador_temp = NULL,
            atualizado_em = CURRENT_TIMESTAMP
        WHERE status = 'AGUARDANDO'
          AND expira_em IS NOT NULL
          AND expira_em <= ${now}
        RETURNING txid
      `;

      return {
        expiredCount: result.rows.length,
        txids: result.rows.map((row) => row.txid)
      };
    });
  }

  return {
    saveCobranca,
    getCobranca,
    updateCobrancaStatus,
    saveDoador,
    processConfirmedTransaction,
    getTransacao,
    expireStaleCharges
  };
}

// Instância padrão resolvida sob demanda para não carregar drivers de DB ao importar `createDbService` em testes
let defaultInstance = null;
function getDefaultDbService() {
  if (!defaultInstance) {
    const { sql, withTransaction } = require('../config/database');
    defaultInstance = createDbService({ sql, withTransaction });
  }
  return defaultInstance;
}

module.exports = {
  createDbService,
  saveCobranca: (...args) => getDefaultDbService().saveCobranca(...args),
  getCobranca: (...args) => getDefaultDbService().getCobranca(...args),
  updateCobrancaStatus: (...args) => getDefaultDbService().updateCobrancaStatus(...args),
  saveDoador: (...args) => getDefaultDbService().saveDoador(...args),
  processConfirmedTransaction: (...args) => getDefaultDbService().processConfirmedTransaction(...args),
  getTransacao: (...args) => getDefaultDbService().getTransacao(...args),
  expireStaleCharges: (...args) => getDefaultDbService().expireStaleCharges(...args)
};
