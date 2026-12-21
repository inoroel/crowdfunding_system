// Rotas de campanhas, transparência pública anonimizada e operações administrativas
const express = require('express');
const router = express.Router();
const {
  createCampaign,
  listCampaigns,
  getCampaignProgress,
  getPublicDonorFeed
} = require('../services/campaignService');
const { expireStaleCharges } = require('../services/dbService');
const { consultChargeLimiter } = require('../middleware/security');
const { adminAuth } = require('../middleware/adminAuth');
const { validateCampanhaId } = require('../utils/validation');

/**
 * GET /api/campanhas
 * Lista campanhas ativas com progresso agregado
 */
router.get('/campanhas', consultChargeLimiter, async (req, res) => {
  try {
    const campanhas = await listCampaigns({ onlyActive: true });
    return res.status(200).json({
      success: true,
      campanhas
    });
  } catch (error) {
    console.error('❌ Erro ao listar campanhas:', error.message);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

/**
 * GET /api/campanhas/:cid/progresso
 * Retorna progresso detalhado de uma campanha
 */
router.get('/campanhas/:cid/progresso', consultChargeLimiter, async (req, res) => {
  try {
    const cidValidado = validateCampanhaId(req.params.cid);
    if (!cidValidado) {
      return res.status(400).json({ error: 'ID de campanha inválido.' });
    }

    const progresso = await getCampaignProgress(cidValidado);
    if (!progresso) {
      return res.status(404).json({ error: 'Campanha não encontrada.' });
    }

    return res.status(200).json({
      success: true,
      campanha: progresso
    });
  } catch (error) {
    console.error('❌ Erro ao consultar progresso da campanha:', error.message);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

/**
 * GET /api/campanhas/:cid/doacoes
 * Feed público anonimizado de doações confirmadas (sem PII sensível)
 */
router.get('/campanhas/:cid/doacoes', consultChargeLimiter, async (req, res) => {
  try {
    const cidValidado = validateCampanhaId(req.params.cid);
    if (!cidValidado) {
      return res.status(400).json({ error: 'ID de campanha inválido.' });
    }

    const doacoes = await getPublicDonorFeed(cidValidado, { limit: req.query.limit });
    return res.status(200).json({
      success: true,
      campanhaId: cidValidado,
      doacoes
    });
  } catch (error) {
    console.error('❌ Erro ao consultar feed público de doações:', error.message);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

/**
 * POST /api/campanhas
 * Cria ou atualiza uma campanha (requer Bearer ADMIN_API_KEY)
 */
router.post('/campanhas', adminAuth, async (req, res) => {
  try {
    const { id, titulo, descricao, metaValor, encerramentoEm } = req.body;
    const campanha = await createCampaign({
      id,
      titulo,
      descricao,
      metaValor,
      encerramentoEm
    });

    return res.status(201).json({
      success: true,
      campanha
    });
  } catch (error) {
    if (error.message && (
      error.message.includes('inválid') ||
      error.message.includes('obrigatório') ||
      error.message.includes('Meta da campanha')
    )) {
      return res.status(400).json({ error: error.message });
    }
    console.error('❌ Erro ao criar campanha:', error.message);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

/**
 * POST /api/admin/expirar-cobrancas
 * Expira cobranças AGUARDANDO vencidas e remove dados temporários de doadores (LGPD)
 */
router.post('/admin/expirar-cobrancas', adminAuth, async (req, res) => {
  try {
    const result = await expireStaleCharges();
    return res.status(200).json({
      success: true,
      expiredCount: result.expiredCount,
      txids: result.txids
    });
  } catch (error) {
    console.error('❌ Erro ao expirar cobranças vencidas:', error.message);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

module.exports = router;
