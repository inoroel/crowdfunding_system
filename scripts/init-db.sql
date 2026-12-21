-- Script consolidado de inicialização do banco de dados PostgreSQL
-- Mantido sincronizado com migrations/001_initial_schema.sql e migrations/002_idempotency_and_campaigns.sql

-- Tabela de cobranças PIX
CREATE TABLE IF NOT EXISTS cobrancas (
    txid VARCHAR(35) PRIMARY KEY,
    valor DECIMAL(10, 2) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'AGUARDANDO',
    campanha_id VARCHAR(50),
    chave_pix VARCHAR(77) NOT NULL,
    brcode TEXT,
    expiracao INTEGER NOT NULL DEFAULT 3600,
    expira_em TIMESTAMP,
    dados_doador_temp JSONB,
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Tabela de doadores (gravada apenas após liquidação confirmada)
CREATE TABLE IF NOT EXISTS doadores (
    id SERIAL PRIMARY KEY,
    nome VARCHAR(255),
    whatsapp VARCHAR(20),
    anonimo BOOLEAN NOT NULL DEFAULT true,
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Tabela de transações confirmadas
CREATE TABLE IF NOT EXISTS transacoes (
    id SERIAL PRIMARY KEY,
    cobranca_txid VARCHAR(35) NOT NULL REFERENCES cobrancas(txid) ON DELETE CASCADE,
    doador_id INTEGER REFERENCES doadores(id) ON DELETE SET NULL,
    end_to_end_id VARCHAR(64),
    valor DECIMAL(10, 2) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'CONFIRMADA',
    confirmado_em TIMESTAMP,
    webhook_recebido_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    dados_webhook JSONB,
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Tabela de campanhas de financiamento coletivo
CREATE TABLE IF NOT EXISTS campanhas (
    id VARCHAR(50) PRIMARY KEY,
    titulo VARCHAR(160) NOT NULL,
    descricao TEXT,
    meta_valor DECIMAL(12, 2) NOT NULL CHECK (meta_valor > 0),
    ativa BOOLEAN NOT NULL DEFAULT true,
    encerramento_em TIMESTAMP,
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Índices para performance e idempotência
CREATE INDEX IF NOT EXISTS idx_cobrancas_status ON cobrancas(status);
CREATE INDEX IF NOT EXISTS idx_cobrancas_campanha ON cobrancas(campanha_id);
CREATE INDEX IF NOT EXISTS idx_cobrancas_aguardando_expira ON cobrancas(expira_em) WHERE status = 'AGUARDANDO';
CREATE INDEX IF NOT EXISTS idx_transacoes_txid ON transacoes(cobranca_txid);
CREATE INDEX IF NOT EXISTS idx_transacoes_doador ON transacoes(doador_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_transacoes_cobranca_txid_confirmada ON transacoes(cobranca_txid) WHERE status = 'CONFIRMADA';
CREATE UNIQUE INDEX IF NOT EXISTS uq_transacoes_end_to_end_id ON transacoes(end_to_end_id) WHERE end_to_end_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_doadores_whatsapp ON doadores(whatsapp) WHERE whatsapp IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_campanhas_ativa ON campanhas(ativa);

-- Função para atualizar o campo atualizado_em automaticamente
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.atualizado_em = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Triggers idempotentes
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger WHERE tgname = 'update_cobrancas_updated_at'
    ) THEN
        CREATE TRIGGER update_cobrancas_updated_at
            BEFORE UPDATE ON cobrancas
            FOR EACH ROW
            EXECUTE FUNCTION update_updated_at_column();
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger WHERE tgname = 'update_campanhas_updated_at'
    ) THEN
        CREATE TRIGGER update_campanhas_updated_at
            BEFORE UPDATE ON campanhas
            FOR EACH ROW
            EXECUTE FUNCTION update_updated_at_column();
    END IF;
END $$;
