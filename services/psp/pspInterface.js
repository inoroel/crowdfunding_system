// Factory para seleção do adaptador PSP PIX conforme PIX_PROVIDER
const { createMockPspAdapter } = require('./mockPspAdapter');
const { createItauPspAdapter } = require('./itauPspAdapter');

let mockSingleton = null;

/**
 * Retorna o adaptador PSP configurado.
 * Provedores suportados:
 * - 'mock': simulador em memória (ideal para testes e dev local)
 * - 'itau': adaptador Itaú PIX API v2 (OAuth2 + mTLS)
 * - 'bb' (padrão legado): integração existente em services/pixService.js
 *
 * @param {string} [providerName=process.env.PIX_PROVIDER]
 * @returns {{ name: string, createCharge: Function, consultCharge: Function }}
 */
function getPspAdapter(providerName = process.env.PIX_PROVIDER) {
  const normalized = (providerName || 'bb').trim().toLowerCase();

  if (normalized === 'mock') {
    if (!mockSingleton) {
      mockSingleton = createMockPspAdapter({
        pixKey: process.env.PIX_KEY || 'mock-pix-key@solsticio.local',
        webhookSecret: process.env.WEBHOOK_SECRET || null
      });
    }
    return mockSingleton;
  }

  if (normalized === 'itau') {
    return createItauPspAdapter(process.env);
  }

  if (normalized === 'bb') {
    // Carregamento lazy para não exigir axios/dotenv quando outro adaptador estiver em uso
    const { createPixCharge, consultPixCharge } = require('../pixService');
    return {
      name: 'bb',
      createCharge: createPixCharge,
      consultCharge: consultPixCharge
    };
  }

  throw new Error(
    `Provedor PIX desconhecido: "${normalized}". Valores suportados: mock, itau, bb.`
  );
}

function resetMockAdapter() {
  mockSingleton = null;
}

module.exports = {
  getPspAdapter,
  resetMockAdapter
};
