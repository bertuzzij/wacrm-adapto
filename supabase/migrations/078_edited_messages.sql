-- ============================================================
-- 078_edited_messages.sql
--
-- Mensagens editadas (pelo atendente no CRM, pelo celular ou pelo cliente).
--
-- O fluxo:
--   - Atendente edita no CRM (dentro da janela de 15 min do WhatsApp) ->
--     CRM chama PUT /api/{session}/chats/{chatId}/messages/{messageId} no WAHA
--     e atualiza `content_text` + `edited_at` aqui.
--   - Cliente ou celular edita -> webhook `message.edited` do WAHA atualiza
--     `content_text` + `edited_at` na linha original.
--
-- `edited_at` é o sinal para a UI exibir o rótulo "Editada" ao lado do
-- horário, igual ao WhatsApp.
--
-- Idempotente — seguro re-executar.
-- ============================================================

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;

COMMENT ON COLUMN messages.edited_at IS
  'Quando a mensagem foi editada pela última vez. NULL = nunca editada. A UI exibe o rótulo "Editada" ao lado do horário.';
