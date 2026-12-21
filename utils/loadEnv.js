// Carrega variáveis de ambiente via dotenv quando disponível (sem quebrar em ambientes sem node_modules)
function loadEnv() {
  try {
    require('dotenv').config();
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') {
      throw error;
    }
  }
}

module.exports = { loadEnv };
