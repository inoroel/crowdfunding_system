// Serviço de gestão de campanhas, metas agregadas e feed público anonimizado
const { validateCampanhaId, validateValor, sanitizeString } = require('../utils/validation');

function roundCurrency(value) {
  const num = Number(value) || 0;
  return Math.round(num * 100) / 100;
}

function calcPercentual(arrecadado, meta) {
  const metaNum = Number(meta) || 0;
  if (metaNum <= 0) return 0;
  return Math.round(((Number(arrecadado) || 0) / metaNum) * 10000) / 100;
}

/**
 * Cria o serviço de campanhas com `sql` injetável (para testes).
 * @param {{ sql: Function }} deps
 */
function createCampaignService({ sql }) {
  async function createCampaign({ id, titulo, descricao = null, metaValor, encerramentoEm = null }) {
    const idValidado = validateCampanhaId(id);
    if (!idValidado) {
      throw new Error('ID de campanha inválido.');
    }

    if (typeof titulo !== 'string') {
      throw new Error('Título da campanha é obrigatório.');
    }
    const tituloLimpo = sanitizeString(titulo).trim().slice(0, 160);
    if (tituloLimpo.length === 0) {
      throw new Error('Título da campanha é obrigatório.');
    }

    const metaValidada = validateValor(metaValor, 1, 100000000);
    if (!metaValidada) {
      throw new Error('Meta da campanha deve ser um valor numérico entre R$ 1,00 e R$ 100.000.000,00.');
    }

    const descricaoLimpa = typeof descricao === 'string' && descricao.trim().length > 0
      ? sanitizeString(descricao).trim()
      : null;

    const encerramentoDate = encerramentoEm ? new Date(encerramentoEm) : null;
    if (encerramentoDate && Number.isNaN(encerramentoDate.getTime())) {
      throw new Error('Data de encerramento inválida.');
    }

    const result = await sql`
      INSERT INTO campanhas (id, titulo, descricao, meta_valor, ativa, encerramento_em)
      VALUES (${idValidado}, ${tituloLimpo}, ${descricaoLimpa}, ${metaValidada}, true, ${encerramentoDate})
      ON CONFLICT (id) DO UPDATE SET
        titulo = EXCLUDED.titulo,
        descricao = EXCLUDED.descricao,
        meta_valor = EXCLUDED.meta_valor,
        encerramento_em = EXCLUDED.encerramento_em,
        atualizado_em = CURRENT_TIMESTAMP
      RETURNING id, titulo, descricao, meta_valor, ativa, encerramento_em, criado_em, atualizado_em
    `;

    const row = result.rows[0];
    return {
      id: row.id,
      titulo: row.titulo,
      descricao: row.descricao,
      metaValor: roundCurrency(row.meta_valor),
      ativa: Boolean(row.ativa),
      encerramentoEm: row.encerramento_em || null,
      criadoEm: row.criado_em || null,
      atualizadoEm: row.atualizado_em || null
    };
  }

  async function listCampaigns({ onlyActive = true } = {}) {
    const result = onlyActive
      ? await sql`
          SELECT
            cp.id,
            cp.titulo,
            cp.descricao,
            cp.meta_valor,
            cp.ativa,
            cp.encerramento_em,
            COALESCE(SUM(CASE WHEN t.status = 'CONFIRMADA' THEN t.valor ELSE 0 END), 0) AS total_arrecadado,
            COUNT(CASE WHEN t.status = 'CONFIRMADA' THEN 1 END) AS total_doacoes
          FROM campanhas cp
          LEFT JOIN cobrancas cb ON cb.campanha_id = cp.id
          LEFT JOIN transacoes t ON t.cobranca_txid = cb.txid AND t.status = 'CONFIRMADA'
          WHERE cp.ativa = true
          GROUP BY cp.id, cp.titulo, cp.descricao, cp.meta_valor, cp.ativa, cp.encerramento_em
          ORDER BY cp.criado_em DESC
        `
      : await sql`
          SELECT
            cp.id,
            cp.titulo,
            cp.descricao,
            cp.meta_valor,
            cp.ativa,
            cp.encerramento_em,
            COALESCE(SUM(CASE WHEN t.status = 'CONFIRMADA' THEN t.valor ELSE 0 END), 0) AS total_arrecadado,
            COUNT(CASE WHEN t.status = 'CONFIRMADA' THEN 1 END) AS total_doacoes
          FROM campanhas cp
          LEFT JOIN cobrancas cb ON cb.campanha_id = cp.id
          LEFT JOIN transacoes t ON t.cobranca_txid = cb.txid AND t.status = 'CONFIRMADA'
          GROUP BY cp.id, cp.titulo, cp.descricao, cp.meta_valor, cp.ativa, cp.encerramento_em
          ORDER BY cp.criado_em DESC
        `;

    return result.rows.map((row) => {
      const metaValor = roundCurrency(row.meta_valor);
      const totalArrecadado = roundCurrency(row.total_arrecadado);
      const totalDoacoes = Number(row.total_doacoes) || 0;
      return {
        id: row.id,
        titulo: row.titulo,
        descricao: row.descricao,
        metaValor,
        ativa: Boolean(row.ativa),
        encerramentoEm: row.encerramento_em || null,
        totalArrecadado,
        totalDoacoes,
        percentualMeta: calcPercentual(totalArrecadado, metaValor)
      };
    });
  }

  async function getCampaignProgress(campaignId) {
    const idValidado = validateCampanhaId(campaignId);
    if (!idValidado) {
      return null;
    }

    const result = await sql`
      SELECT
        cp.id,
        cp.titulo,
        cp.descricao,
        cp.meta_valor,
        cp.ativa,
        cp.encerramento_em,
        COALESCE(SUM(CASE WHEN t.status = 'CONFIRMADA' THEN t.valor ELSE 0 END), 0) AS total_arrecadado,
        COUNT(CASE WHEN t.status = 'CONFIRMADA' THEN 1 END) AS total_doacoes,
        COUNT(DISTINCT CASE WHEN cb.status = 'AGUARDANDO' THEN cb.txid END) AS cobrancas_pendentes
      FROM campanhas cp
      LEFT JOIN cobrancas cb ON cb.campanha_id = cp.id
      LEFT JOIN transacoes t ON t.cobranca_txid = cb.txid AND t.status = 'CONFIRMADA'
      WHERE cp.id = ${idValidado}
      GROUP BY cp.id, cp.titulo, cp.descricao, cp.meta_valor, cp.ativa, cp.encerramento_em
    `;

    if (result.rows.length === 0) {
      return null;
    }

    const row = result.rows[0];
    const metaValor = roundCurrency(row.meta_valor);
    const totalArrecadado = roundCurrency(row.total_arrecadado);
    const totalDoacoes = Number(row.total_doacoes) || 0;
    const cobrancasPendentes = Number(row.cobrancas_pendentes) || 0;

    return {
      id: row.id,
      titulo: row.titulo,
      descricao: row.descricao,
      metaValor,
      ativa: Boolean(row.ativa),
      encerramentoEm: row.encerramento_em || null,
      totalArrecadado,
      totalDoacoes,
      ticketMedio: totalDoacoes > 0 ? roundCurrency(totalArrecadado / totalDoacoes) : 0,
      cobrancasPendentes,
      percentualMeta: calcPercentual(totalArrecadado, metaValor)
    };
  }

  /**
   * Retorna o feed público de doações confirmadas da campanha.
   * Nunca expõe whatsapp, dados_webhook ou IDs internos de doadores/transações.
   */
  async function getPublicDonorFeed(campaignId, { limit = 20 } = {}) {
    const idValidado = validateCampanhaId(campaignId);
    if (!idValidado) {
      return [];
    }

    const parsedLimit = parseInt(limit, 10);
    const safeLimit = Math.min(Math.max(Number.isNaN(parsedLimit) ? 20 : parsedLimit, 1), 50);

    const result = await sql`
      SELECT
        t.valor,
        t.confirmado_em,
        d.nome,
        d.anonimo
      FROM transacoes t
      INNER JOIN cobrancas cb ON t.cobranca_txid = cb.txid
      LEFT JOIN doadores d ON t.doador_id = d.id
      WHERE cb.campanha_id = ${idValidado}
        AND t.status = 'CONFIRMADA'
      ORDER BY t.confirmado_em DESC
      LIMIT ${safeLimit}
    `;

    return result.rows.map((row) => {
      const isAnonimo = row.anonimo !== false || !row.nome;
      return {
        doador: isAnonimo ? 'Apoiador Anônimo' : row.nome,
        anonimo: isAnonimo,
        valor: roundCurrency(row.valor),
        confirmadoEm: row.confirmado_em
      };
    });
  }

  return {
    createCampaign,
    listCampaigns,
    getCampaignProgress,
    getPublicDonorFeed
  };
}

let defaultCampaignService = null;
function getDefaultCampaignService() {
  if (!defaultCampaignService) {
    const { sql } = require('../config/database');
    defaultCampaignService = createCampaignService({ sql });
  }
  return defaultCampaignService;
}

module.exports = {
  createCampaignService,
  createCampaign: (...args) => getDefaultCampaignService().createCampaign(...args),
  listCampaigns: (...args) => getDefaultCampaignService().listCampaigns(...args),
  getCampaignProgress: (...args) => getDefaultCampaignService().getCampaignProgress(...args),
  getPublicDonorFeed: (...args) => getDefaultCampaignService().getPublicDonorFeed(...args)
};
