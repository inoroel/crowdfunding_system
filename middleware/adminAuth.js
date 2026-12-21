// Middleware de autenticação fail-closed para endpoints administrativos via Bearer token
const crypto = require('crypto');

/**
 * Cria o middleware de autenticação administrativa.
 * - Retorna 503 se ADMIN_API_KEY não estiver configurado (fail-closed).
 * - Retorna 401 se o header Authorization estiver ausente ou inválido.
 * @param {Object} [env=process.env]
 */
function createAdminAuth(env = process.env) {
  return function adminAuth(req, res, next) {
    const expectedKey = env.ADMIN_API_KEY;

    if (typeof expectedKey !== 'string' || expectedKey.trim().length === 0) {
      return res.status(503).json({
        success: false,
        error: 'Autenticação administrativa não configurada.'
      });
    }

    const authHeader = req.headers && (req.headers.authorization || req.headers.Authorization);
    if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        error: 'Não autorizado'
      });
    }

    const providedKey = authHeader.slice('Bearer '.length).trim();
    const providedBuf = Buffer.from(providedKey, 'utf8');
    const expectedBuf = Buffer.from(expectedKey.trim(), 'utf8');

    if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
      return res.status(401).json({
        success: false,
        error: 'Não autorizado'
      });
    }

    return next();
  };
}

const adminAuth = createAdminAuth();

module.exports = {
  createAdminAuth,
  adminAuth
};
