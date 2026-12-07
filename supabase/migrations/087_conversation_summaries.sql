-- ============================================================
-- 087_conversation_summaries.sql
--
-- Resumo estruturado de conversa gerado por IA na barra lateral
-- do contato (Inbox).
--
-- O que esta migration faz:
--   1. Cria `public.adapto_conversation_summaries` (1 resumo por
--      conversa, atualizado via upsert sob demanda).
--   2. Salva o resumo estruturado em JSONB + metadados da janela
--      analisada (`message_limit`, `messages_analyzed`,
--      `last_message_id`, `last_message_at`) para compartilhar o
--      resultado entre toda a equipe e sinalizar quando chegarem
--      mensagens novas.
--   3. Habilita RLS: leitura para qualquer membro (`viewer+`),
--      criação/atualização/exclusão para `agent+`.
--
-- Idempotente — seguro re-executar.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.adapto_conversation_summaries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL UNIQUE REFERENCES public.conversations(id) ON DELETE CASCADE,
  summary JSONB NOT NULL
    CHECK (jsonb_typeof(summary) = 'object'),
  message_limit INTEGER NOT NULL DEFAULT 20
    CHECK (message_limit BETWEEN 5 AND 50),
  messages_analyzed INTEGER NOT NULL DEFAULT 0
    CHECK (messages_analyzed >= 0),
  last_message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  last_message_at TIMESTAMPTZ,
  provider TEXT,
  model TEXT,
  generated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.adapto_conversation_summaries IS
  'Último resumo estruturado gerado por IA para cada conversa, compartilhado entre os membros da conta.';

CREATE INDEX IF NOT EXISTS idx_adapto_conversation_summaries_account
  ON public.adapto_conversation_summaries (account_id);

DROP TRIGGER IF EXISTS set_updated_at ON public.adapto_conversation_summaries;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.adapto_conversation_summaries
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.adapto_conversation_summaries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adapto_conversation_summaries_select
  ON public.adapto_conversation_summaries;
CREATE POLICY adapto_conversation_summaries_select
  ON public.adapto_conversation_summaries
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS adapto_conversation_summaries_insert
  ON public.adapto_conversation_summaries;
CREATE POLICY adapto_conversation_summaries_insert
  ON public.adapto_conversation_summaries
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_conversation_summaries_update
  ON public.adapto_conversation_summaries;
CREATE POLICY adapto_conversation_summaries_update
  ON public.adapto_conversation_summaries
  FOR UPDATE USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_conversation_summaries_delete
  ON public.adapto_conversation_summaries;
CREATE POLICY adapto_conversation_summaries_delete
  ON public.adapto_conversation_summaries
  FOR DELETE USING (is_account_member(account_id, 'agent'));
