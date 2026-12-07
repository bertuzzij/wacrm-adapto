-- ============================================================
-- 088_tasks.sql
--
-- Módulo core de Tarefas (`/tasks`): lembretes operacionais,
-- encaminhamento de itens para outro lead, follow-ups, checklist
-- interno e vínculo direto com chats, mensagens, mensagens
-- agendadas, compromissos da Agenda e negócios.
--
-- O que esta migration faz:
--   1. Cria `public.adapto_tasks` com prioridade, status, prazo
--      opcional, checklist JSONB, lembrete interno/Push e todos
--      os vínculos contextuais (origem, destino, agendamento,
--      compromisso e negócio).
--   2. Cria índices para listagem priorizada, badge de pendências,
--      painel da Inbox e disparador de lembretes vencidos.
--   3. Amplia `notifications_type_check` em `public.notifications`
--      para aceitar `'task_reminder'` e `'task_assigned'`.
--   4. Habilita RLS (`viewer` lê, `agent+` cria/edita/exclui) e
--      publica `public.adapto_tasks` no Supabase Realtime.
--
-- Idempotente — seguro re-executar.
-- ============================================================

-- ============================================================
-- 1. TABELA DE TAREFAS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.adapto_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  assigned_to UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  task_type TEXT NOT NULL DEFAULT 'reminder'
    CHECK (
      task_type IN (
        'reminder',
        'forward',
        'follow_up',
        'appointment',
        'scheduled_action',
        'other'
      )
    ),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'in_progress', 'completed', 'cancelled')),
  priority TEXT NOT NULL DEFAULT 'medium'
    CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  due_at TIMESTAMPTZ,
  -- Lembrete interno (notifications + OneSignal Push) para a equipe
  reminder_minutes_before INTEGER
    CHECK (reminder_minutes_before IS NULL OR reminder_minutes_before >= 0),
  reminder_at TIMESTAMPTZ,
  reminder_sent_at TIMESTAMPTZ,
  -- Contexto principal / origem (contato, chat e mensagem específica)
  contact_id UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  source_message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  source_message_preview TEXT,
  -- Destino (quando a tarefa envolve encaminhar item para outro lead)
  target_contact_id UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  target_conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  -- Vínculos com Mensagem Agendada, Compromisso da Agenda e Negócio
  scheduled_message_id UUID REFERENCES public.adapto_scheduled_messages(id) ON DELETE SET NULL,
  agenda_event_id UUID REFERENCES public.adapto_agenda_events(id) ON DELETE SET NULL,
  deal_id UUID REFERENCES public.deals(id) ON DELETE SET NULL,
  -- Subtarefas / checklist interno: [{ id, text, done }]
  checklist JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(checklist) = 'array'),
  completed_at TIMESTAMPTZ,
  completed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.adapto_tasks IS
  'Tarefas operacionais do CRM (lembretes, encaminhamentos para outro lead, follow-ups e ações atreladas a chats e mensagens agendadas).';

CREATE INDEX IF NOT EXISTS idx_adapto_tasks_account_status_due
  ON public.adapto_tasks (account_id, status, due_at NULLS LAST);

CREATE INDEX IF NOT EXISTS idx_adapto_tasks_account_assigned_open
  ON public.adapto_tasks (account_id, assigned_to)
  WHERE status IN ('pending', 'in_progress');

CREATE INDEX IF NOT EXISTS idx_adapto_tasks_contact
  ON public.adapto_tasks (account_id, contact_id)
  WHERE contact_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_adapto_tasks_target_contact
  ON public.adapto_tasks (account_id, target_contact_id)
  WHERE target_contact_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_adapto_tasks_conversation
  ON public.adapto_tasks (account_id, conversation_id)
  WHERE conversation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_adapto_tasks_scheduled_message
  ON public.adapto_tasks (account_id, scheduled_message_id)
  WHERE scheduled_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_adapto_tasks_agenda_event
  ON public.adapto_tasks (account_id, agenda_event_id)
  WHERE agenda_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_adapto_tasks_due_reminder
  ON public.adapto_tasks (reminder_at)
  WHERE status IN ('pending', 'in_progress')
    AND reminder_at IS NOT NULL
    AND reminder_sent_at IS NULL;

DROP TRIGGER IF EXISTS set_updated_at ON public.adapto_tasks;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.adapto_tasks
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.adapto_tasks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adapto_tasks_select ON public.adapto_tasks;
CREATE POLICY adapto_tasks_select ON public.adapto_tasks
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS adapto_tasks_insert ON public.adapto_tasks;
CREATE POLICY adapto_tasks_insert ON public.adapto_tasks
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_tasks_update ON public.adapto_tasks;
CREATE POLICY adapto_tasks_update ON public.adapto_tasks
  FOR UPDATE USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_tasks_delete ON public.adapto_tasks;
CREATE POLICY adapto_tasks_delete ON public.adapto_tasks
  FOR DELETE USING (is_account_member(account_id, 'agent'));

-- ============================================================
-- 2. AMPLIAR CHECK CONSTRAINT DE `notifications.type`
-- ============================================================
DO $$
DECLARE
  v_constraint TEXT;
BEGIN
  FOR v_constraint IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'notifications'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%type%'
  LOOP
    EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT %I', v_constraint);
  END LOOP;

  ALTER TABLE public.notifications
    ADD CONSTRAINT notifications_type_check
    CHECK (
      type IN (
        'conversation_assigned',
        'agenda_reminder',
        'scheduled_message_failed',
        'task_reminder',
        'task_assigned'
      )
    );
END $$;

-- ============================================================
-- 3. PUBLICAR NO SUPABASE REALTIME (IDEMPOTENTE)
-- ============================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'adapto_tasks'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.adapto_tasks;
  END IF;
END $$;
