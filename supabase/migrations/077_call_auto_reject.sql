-- ============================================================
-- 077_call_auto_reject.sql
--
-- Regra dinâmica de recusa e resposta automática para ligações
-- recebidas do WhatsApp no modo WAHA.
--
-- 1. `accounts.call_auto_reject` (JSONB):
--    Armazena por conta:
--      - forceReject (boolean): chave manual para forçar recusa imediata
--      - startTime / endTime (HH:mm): horário de atendimento por ligação
--      - activeDays (number[]): dias da semana ativos (0=Dom..6=Sáb)
--      - timezone (text): fuso horário IANA (padrão America/Sao_Paulo)
--      - autoReplyText (text): mensagem automática ao recusar
--      - cooldownMinutes (number): trava anti-spam entre respostas
--
--    NULL significa "usar padrão do sistema" (08:00–17:00, seg–sex,
--    America/Sao_Paulo, forceReject=false).
--
-- 2. `waha_call_cooldowns`:
--    Registra o último envio de resposta automática por (account_id,
--    caller_phone) para evitar spam quando o contato liga várias vezes
--    seguidas. Acessada apenas pelo webhook via service_role.
--
-- Idempotente — seguro re-executar.
-- ============================================================

ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS call_auto_reject JSONB DEFAULT NULL;

COMMENT ON COLUMN accounts.call_auto_reject IS
  'Configuração de recusa e resposta automática para ligações WhatsApp no modo WAHA.';

CREATE TABLE IF NOT EXISTS waha_call_cooldowns (
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  caller_phone TEXT NOT NULL,
  last_replied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, caller_phone)
);

ALTER TABLE waha_call_cooldowns ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE waha_call_cooldowns IS
  'Controle de cooldown anti-spam para respostas automáticas de recusa de ligação WAHA (acesso exclusivo via service_role).';
