// Serviço de processamento de webhooks PIX (com suporte a DI para testes)
const crypto = require('crypto');
const { loadEnv } = require('../utils/loadEnv');
const { validateTxid } = require('../utils/validation');

loadEnv();

/**
 * Extrai dados do webhook PIX
 * @param {Object} webhookBody - Corpo do webhook recebido
 * @returns {Object|null} Dados extraídos ou null se inválido
 */
function extractWebhookData(webhookBody) {
  try {
    if (!webhookBody || typeof webhookBody !== 'object') {
      throw new Error('Payload do webhook inválido');
    }

    const pix = webhookBody.pix?.[0] || webhookBody;

    const txid = pix.txid || webhookBody.txid;
    if (!txid || typeof txid !== 'string') {
      throw new Error('TXID não encontrado ou inválido no webhook');
    }

    if (!validateTxid(txid)) {
      throw new Error('TXID do webhook tem formato inválido');
    }

    const valor = pix.valor ? parseFloat(pix.valor) : null;
    if (valor !== null && (Number.isNaN(valor) || valor <= 0)) {
      throw new Error('Valor do webhook inválido');
    }

    return {
      txid,
      endToEndId: pix.endToEndId || null,
      valor,
      horario: pix.horario || new Date().toISOString(),
      status: 'CONFIRMADA',
      chave: pix.chave || webhookBody.chave || null,
      infoPagador: pix.infoPagador || webhookBody.infoPagador || null,
      rawData: webhookBody
    };
  } catch (error) {
    console.error('❌ Erro ao extrair dados do webhook:', error.message);
    return null;
  }
}

/**
 * Cria o serviço de processamento de webhooks com dependências injetáveis.
 * @param {Object} [deps]
 * @param {Object} [deps.dbService]
 * @param {Object} [deps.env=process.env]
 */
function createWebhookService({ dbService = null, env = process.env } = {}) {
  function resolveDb() {
    return dbService || require('./dbService');
  }

  /**
   * Valida a assinatura HMAC-SHA256 do webhook.
   * Rejeita ausência de assinatura quando WEBHOOK_SECRET está configurado ou em produção.
   */
  function validateWebhookSignature(payload, signature) {
    const webhookSecret = env.WEBHOOK_SECRET;

    if (!webhookSecret) {
      if (env.NODE_ENV === 'production') {
        console.error('❌ CRÍTICO: WEBHOOK_SECRET não configurado em produção!');
        return false;
      }
      console.warn('⚠️  WEBHOOK_SECRET não configurado - validação de assinatura desabilitada (apenas em desenvolvimento)');
      return true;
    }

    if (!signature) {
      console.error('❌ Webhook recebido sem assinatura');
      return false;
    }

    const expectedSignature = crypto
      .createHmac('sha256', webhookSecret)
      .update(JSON.stringify(payload))
      .digest('hex');

    const signatureBuffer = Buffer.from(String(signature), 'utf8');
    const expectedBuffer = Buffer.from(expectedSignature, 'utf8');

    if (signatureBuffer.length !== expectedBuffer.length) {
      return false;
    }

    return crypto.timingSafeEqual(signatureBuffer, expectedBuffer);
  }

  /**
   * Processa um webhook de pagamento confirmado com verificação de assinatura e idempotência.
   */
  async function processWebhook(webhookBody, signature = null, doadorData = null) {
    try {
      // 1. Valida assinatura (obrigatória em produção ou quando WEBHOOK_SECRET estiver configurado)
      if (!validateWebhookSignature(webhookBody, signature)) {
        throw new Error('Assinatura do webhook inválida');
      }

      // 2. Extrai dados do webhook
      const webhookData = extractWebhookData(webhookBody);
      if (!webhookData || !webhookData.txid) {
        throw new Error('Dados do webhook inválidos ou txid não encontrado');
      }

      const db = resolveDb();

      // 3. Verifica se a cobrança existe no banco
      const cobranca = await db.getCobranca(webhookData.txid);
      if (!cobranca) {
        console.warn(`⚠️  Webhook recebido para cobrança inexistente: ${webhookData.txid}`);
      }

      // 4. Verifica se já foi processado (fast-path idempotente antes da transação)
      const existingTransaction = await db.getTransacao(webhookData.txid);
      if (existingTransaction && existingTransaction.status === 'CONFIRMADA') {
        console.log(`ℹ️  Transação ${webhookData.txid} já foi processada anteriormente`);
        return {
          success: true,
          idempotent: true,
          message: 'Transação já processada',
          transacao: existingTransaction
        };
      }

      // 5. Processa a transação confirmada dentro de transação SQL com lock FOR UPDATE
      const result = await db.processConfirmedTransaction(webhookData, doadorData);
      if (!result) {
        throw new Error('Falha ao processar transação no banco de dados');
      }

      console.log(`✅ Webhook processado com sucesso para txid: ${webhookData.txid}`);

      return {
        success: true,
        idempotent: !!result.idempotent,
        message: result.idempotent
          ? 'Transação já processada'
          : 'Transação confirmada e processada',
        transacao: result.transacao,
        doador: result.doador
      };
    } catch (error) {
      console.error('❌ Erro ao processar webhook:', error.message);
      return {
        success: false,
        error: error.message
      };
    }
  }

  return {
    validateWebhookSignature,
    extractWebhookData,
    processWebhook
  };
}

const defaultService = createWebhookService();

module.exports = {
  createWebhookService,
  validateWebhookSignature: (...args) => defaultService.validateWebhookSignature(...args),
  extractWebhookData,
  processWebhook: (...args) => defaultService.processWebhook(...args)
};
