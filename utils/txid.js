// Gerador de TXID compatível com as regras do BACEN (alfanumérico, 26-35 caracteres)
const crypto = require('crypto');
const { validateCampanhaId, validateTxid } = require('./validation');

/**
 * Gera um TXID único, alfanumérico e rastreável por campanha.
 * Formato: 'solsticio' (9) + campaignCode (4) + randomHex (16) = 29 caracteres.
 * @param {string} cid - Identificador da campanha
 * @returns {string} TXID válido
 */
function generateTxid(cid) {
  const cidValidado = validateCampanhaId(cid);
  if (!cidValidado) {
    throw new Error('ID de Campanha (cid) inválido para geração de TXID.');
  }

  const prefixo = 'solsticio'; // 9 caracteres
  const campaignCode = cidValidado
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 4)
    .padStart(4, '0'); // 4 caracteres alfanuméricos
  const randomSuffix = crypto.randomBytes(8).toString('hex'); // 16 caracteres hexadecimais

  const txid = `${prefixo}${campaignCode}${randomSuffix}`;

  if (!validateTxid(txid)) {
    throw new Error('Falha ao gerar TXID válido.');
  }

  return txid;
}

module.exports = { generateTxid };
