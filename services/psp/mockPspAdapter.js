// Simulador em memória da API PIX v2 para testes locais e de integração
const crypto = require('crypto');
const { validateTxid, validateValor, sanitizeString } = require('../../utils/validation');

/**
 * Cria um adaptador PSP mockado com ciclo completo de cobrança e liquidação.
 * @param {Object} [options]
 * @param {string} [options.pixKey='mock-pix-key@solsticio.local']
 * @param {string} [options.webhookSecret]
 */
function createMockPspAdapter({
  pixKey = 'mock-pix-key@solsticio.local',
  webhookSecret = null
} = {}) {
  const charges = new Map();

  async function createCharge(txid, valor, solicitacaoPagador = 'Doação para o Festival Solsticio', expiracao = 3600) {
    if (!validateTxid(txid)) {
      throw new Error('TXID inválido');
    }

    const valorValidado = validateValor(valor);
    if (!valorValidado) {
      throw new Error('Valor inválido');
    }

    const mensagemSanitizada = sanitizeString(solicitacaoPagador).slice(0, 140);
    const expiracaoValidada = Math.min(Math.max(parseInt(expiracao, 10) || 3600, 60), 86400);
    const valorFormatado = valorValidado.toFixed(2);
    const criadoEm = new Date().toISOString();
    const brCode = `00020126580014BR.GOV.BCB.PIX0136${pixKey}52040000530398654${String(valorFormatado.length).padStart(2, '0')}${valorFormatado}5802BR5920FESTIVAL SOLSTICIO6009SAO PAULO62${String(txid.length + 4).padStart(2, '0')}05${String(txid.length).padStart(2, '0')}${txid}6304MOCK`;

    const charge = {
      status: 'ATIVA',
      txid,
      brCode,
      expiracao: expiracaoValidada,
      valor: valorFormatado,
      chave: pixKey,
      solicitacaoPagador: mensagemSanitizada,
      criadoEm,
      atualizadoEm: criadoEm,
      pagamento: null
    };

    charges.set(txid, charge);

    return {
      status: charge.status,
      txid: charge.txid,
      brCode: charge.brCode,
      expiracao: charge.expiracao,
      valor: charge.valor,
      chave: charge.chave,
      criadoEm: charge.criadoEm
    };
  }

  async function consultCharge(txid) {
    if (!validateTxid(txid)) {
      throw new Error('TXID inválido');
    }

    const charge = charges.get(txid);
    if (!charge) {
      return null;
    }

    return {
      status: charge.status,
      txid: charge.txid,
      brCode: charge.brCode,
      valor: charge.valor,
      chave: charge.chave,
      criadoEm: charge.criadoEm,
      atualizadoEm: charge.atualizadoEm,
      pagamento: charge.pagamento ? { ...charge.pagamento } : null
    };
  }

  /**
   * Simula a liquidação de uma cobrança PIX e gera o payload de webhook correspondente.
   * @param {string} txid
   * @param {Object} [options]
   * @param {string} [options.endToEndId]
   * @param {string} [options.horario]
   */
  function simulatePayment(txid, { endToEndId, horario } = {}) {
    const charge = charges.get(txid);
    if (!charge) {
      throw new Error(`Cobrança mock não encontrada para txid: ${txid}`);
    }

    const paidAt = horario || new Date().toISOString();
    const e2eId = endToEndId || `E00000000${crypto.randomBytes(11).toString('hex').toUpperCase()}`.slice(0, 32);

    charge.status = 'CONCLUIDA';
    charge.atualizadoEm = paidAt;
    charge.pagamento = {
      endToEndId: e2eId,
      txid: charge.txid,
      valor: charge.valor,
      horario: paidAt
    };

    const payload = {
      pix: [
        {
          txid: charge.txid,
          endToEndId: e2eId,
          valor: charge.valor,
          horario: paidAt,
          chave: charge.chave
        }
      ]
    };

    const secret = webhookSecret || process.env.WEBHOOK_SECRET;
    const signature = secret
      ? crypto.createHmac('sha256', secret).update(JSON.stringify(payload)).digest('hex')
      : null;

    return { payload, signature, pagamento: { ...charge.pagamento } };
  }

  return {
    name: 'mock',
    createCharge,
    consultCharge,
    simulatePayment
  };
}

module.exports = { createMockPspAdapter };
