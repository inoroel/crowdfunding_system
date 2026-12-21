// Adaptador Itaú PIX API v2 (OAuth2 + mTLS)
// Estrutura preparada para receber os endpoints e contratos oficiais do manual da API PIX do Itaú.

const REQUIRED_ITAU_ENV = [
  'ITAU_CLIENT_ID',
  'ITAU_CLIENT_SECRET',
  'ITAU_PIX_KEY',
  'ITAU_CERT_PATH',
  'ITAU_KEY_PATH'
];

/**
 * Valida a presença das variáveis de ambiente obrigatórias para o Itaú PIX API v2.
 * @param {Object} [config=process.env]
 * @returns {{ valid: boolean, missing: string[] }}
 */
function validateItauConfig(config = process.env) {
  const missing = REQUIRED_ITAU_ENV.filter((key) => {
    const value = config[key];
    return typeof value !== 'string' || value.trim().length === 0;
  });

  return {
    valid: missing.length === 0,
    missing
  };
}

function buildPendingSpecError(operation) {
  return new Error(
    `Itaú PIX API v2 adapter (${operation}) is pending endpoint and mTLS wiring against the official Itaú API manual.`
  );
}

/**
 * Cria o adaptador Itaú PIX API v2.
 * @param {Object} [config=process.env]
 */
function createItauPspAdapter(config = process.env) {
  function assertReady() {
    const check = validateItauConfig(config);
    if (!check.valid) {
      throw new Error(
        `Configuração Itaú PIX API v2 incompleta. Variáveis ausentes: ${check.missing.join(', ')}`
      );
    }
  }

  async function createCharge() {
    assertReady();
    throw buildPendingSpecError('createCharge');
  }

  async function consultCharge() {
    assertReady();
    throw buildPendingSpecError('consultCharge');
  }

  return {
    name: 'itau',
    createCharge,
    consultCharge
  };
}

module.exports = {
  REQUIRED_ITAU_ENV,
  validateItauConfig,
  createItauPspAdapter
};
