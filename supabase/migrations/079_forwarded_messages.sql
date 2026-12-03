-- ============================================================
-- 079_forwarded_messages.sql
--
-- Marca mensagens encaminhadas (pelo atendente no CRM ou recebidas
-- já encaminhadas no WhatsApp).
--
-- A UI exibe o selo discreto "Encaminhada" no topo da bolha,
-- igual ao WhatsApp.
--
-- Idempotente — seguro re-executar.
-- ============================================================

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS is_forwarded BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN messages.is_forwarded IS
  'True quando a mensagem foi encaminhada. A UI exibe o rótulo "Encaminhada" no topo da bolha.';
