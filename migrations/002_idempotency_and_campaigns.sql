-- Migration 002: Idempotência em nível de banco, expiração de cobranças e gestão de campanhas

-- 1. end_to_end_id para rastreabilidade BACEN e prevenção de liquidações duplicadas
ALTER TABLE transacoes
    ADD COLUMN IF NOT EXISTS end_to_end_id VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS uq_transacoes_cobranca_txid_confirmada
    ON transacoes(cobranca_txid)
    WHERE status = 'CONFIRMADA';

CREATE UNIQUE INDEX IF NOT EXISTS uq_transacoes_end_to_end_id
    ON transacoes(end_to_end_id)
    WHERE end_to_end_id IS NOT NULL;

-- 2. Expiração explícita de cobranças para limpeza periódica de PII temporário
ALTER TABLE cobrancas
    ADD COLUMN IF NOT EXISTS expira_em TIMESTAMP;

UPDATE cobrancas
    SET expira_em = criado_em + (expiracao * INTERVAL '1 second')
    WHERE expira_em IS NULL;

CREATE INDEX IF NOT EXISTS idx_cobrancas_aguardando_expira
    ON cobrancas(expira_em)
    WHERE status = 'AGUARDANDO';

-- 3. Tabela de campanhas de financiamento coletivo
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

CREATE INDEX IF NOT EXISTS idx_campanhas_ativa ON campanhas(ativa);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger WHERE tgname = 'update_campanhas_updated_at'
    ) THEN
        CREATE TRIGGER update_campanhas_updated_at
            BEFORE UPDATE ON campanhas
            FOR EACH ROW
            EXECUTE FUNCTION update_updated_at_column();
    END IF;
END $$;
