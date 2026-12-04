-- ============================================================
-- 085_agenda_and_scheduled_messages.sql
--
-- Módulo core de Agenda (compromissos/follow-ups vinculados a
-- contatos e negócios) e Agendamento de Mensagens (texto e mídia,
-- recorrência e cancelamento automático quando o cliente responde).
--
-- O que esta migration faz:
--   1. Cria `public.adapto_agenda_events` com lembrete interno/Push
--      para a equipe e lembrete opcional no WhatsApp do cliente.
--   2. Cria `public.adapto_scheduled_messages` com suporte a mídia,
--      recorrência (daily/weekly/monthly), cancel_on_reply e trava
--      atômica (`locked_at`, `attempts`) para disparo confiável.
--   3. Amplia a constraint CHECK de `public.notifications.type`
--      para aceitar `'agenda_reminder'` e `'scheduled_message_failed'`.
--   4. Habilita RLS (is_account_member) e publica ambas as tabelas
--      no Supabase Realtime.
--
-- Idempotente — seguro re-executar.
-- ============================================================

-- ============================================================
-- 1. TABELA DE COMPROMISSOS DA AGENDA
-- ============================================================
CREATE TABLE IF NOT EXISTS public.adapto_agenda_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  assigned_to UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  contact_id UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  deal_id UUID REFERENCES public.deals(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  event_type TEXT NOT NULL DEFAULT 'meeting'
    CHECK (event_type IN ('meeting', 'call', 'follow_up', 'visit', 'task', 'other')),
  status TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'completed', 'cancelled')),
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ,
  all_day BOOLEAN NOT NULL DEFAULT false,
  color TEXT,
  -- Lembrete interno (notifications + OneSignal Push) para a equipe
  reminder_minutes_before INTEGER
    CHECK (reminder_minutes_before IS NULL OR reminder_minutes_before >= 0),
  reminder_at TIMESTAMPTZ,
  reminder_sent_at TIMESTAMPTZ,
  -- Lembrete automático opcional no WhatsApp do cliente
  whatsapp_reminder_enabled BOOLEAN NOT NULL DEFAULT false,
  whatsapp_reminder_minutes_before INTEGER
    CHECK (
      whatsapp_reminder_minutes_before IS NULL
      OR whatsapp_reminder_minutes_before >= 0
    ),
  whatsapp_reminder_message TEXT,
  whatsapp_reminder_at TIMESTAMPTZ,
  whatsapp_reminder_status TEXT NOT NULL DEFAULT 'none'
    CHECK (
      whatsapp_reminder_status IN (
        'none',
        'pending',
        'sending',
        'sent',
        'failed',
        'cancelled'
      )
    ),
  whatsapp_reminder_sent_at TIMESTAMPTZ,
  whatsapp_reminder_error TEXT,
  whatsapp_reminder_message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.adapto_agenda_events IS
  'Compromissos, retornos e tarefas da Agenda do CRM, com lembretes para a equipe e lembrete opcional no WhatsApp do cliente.';

CREATE INDEX IF NOT EXISTS idx_adapto_agenda_events_account_starts
  ON public.adapto_agenda_events (account_id, starts_at);

CREATE INDEX IF NOT EXISTS idx_adapto_agenda_events_contact
  ON public.adapto_agenda_events (account_id, contact_id)
  WHERE contact_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_adapto_agenda_events_due_team_reminder
  ON public.adapto_agenda_events (reminder_at)
  WHERE status = 'scheduled'
    AND reminder_at IS NOT NULL
    AND reminder_sent_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_adapto_agenda_events_due_wa_reminder
  ON public.adapto_agenda_events (whatsapp_reminder_at)
  WHERE status = 'scheduled'
    AND whatsapp_reminder_enabled = true
    AND whatsapp_reminder_status = 'pending'
    AND whatsapp_reminder_at IS NOT NULL;

DROP TRIGGER IF EXISTS set_updated_at ON public.adapto_agenda_events;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.adapto_agenda_events
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.adapto_agenda_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adapto_agenda_events_select ON public.adapto_agenda_events;
CREATE POLICY adapto_agenda_events_select ON public.adapto_agenda_events
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS adapto_agenda_events_insert ON public.adapto_agenda_events;
CREATE POLICY adapto_agenda_events_insert ON public.adapto_agenda_events
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_agenda_events_update ON public.adapto_agenda_events;
CREATE POLICY adapto_agenda_events_update ON public.adapto_agenda_events
  FOR UPDATE USING (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_agenda_events_delete ON public.adapto_agenda_events;
CREATE POLICY adapto_agenda_events_delete ON public.adapto_agenda_events
  FOR DELETE USING (is_account_member(account_id, 'agent'));

-- ============================================================
-- 2. TABELA DE MENSAGENS AGENDADAS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.adapto_scheduled_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  contact_id UUID NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  deal_id UUID REFERENCES public.deals(id) ON DELETE SET NULL,
  message_type TEXT NOT NULL DEFAULT 'text'
    CHECK (message_type IN ('text', 'image', 'video', 'document', 'audio')),
  content_text TEXT,
  media_url TEXT,
  media_path TEXT,
  filename TEXT,
  scheduled_for TIMESTAMPTZ NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
  recurrence TEXT NOT NULL DEFAULT 'none'
    CHECK (recurrence IN ('none', 'daily', 'weekly', 'monthly')),
  recurrence_interval INTEGER NOT NULL DEFAULT 1
    CHECK (recurrence_interval >= 1 AND recurrence_interval <= 365),
  recurrence_until TIMESTAMPTZ,
  recurrence_parent_id UUID REFERENCES public.adapto_scheduled_messages(id) ON DELETE SET NULL,
  cancel_on_reply BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'cancelled')),
  cancel_reason TEXT
    CHECK (
      cancel_reason IS NULL
      OR cancel_reason IN ('user_cancelled', 'contact_replied', 'conversation_deleted')
    ),
  error_message TEXT,
  sent_at TIMESTAMPTZ,
  sent_message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  locked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.adapto_scheduled_messages IS
  'Mensagens WhatsApp agendadas pelo CRM (texto ou mídia), com suporte a recorrência e cancelamento automático ao responder.';

CREATE INDEX IF NOT EXISTS idx_adapto_scheduled_messages_account_time
  ON public.adapto_scheduled_messages (account_id, scheduled_for);

CREATE INDEX IF NOT EXISTS idx_adapto_scheduled_messages_due
  ON public.adapto_scheduled_messages (scheduled_for)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_adapto_scheduled_messages_conv_pending
  ON public.adapto_scheduled_messages (account_id, conversation_id)
  WHERE status = 'pending' AND conversation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_adapto_scheduled_messages_cancel_on_reply
  ON public.adapto_scheduled_messages (account_id, contact_id)
  WHERE status = 'pending' AND cancel_on_reply = true;

CREATE INDEX IF NOT EXISTS idx_adapto_scheduled_messages_stalled
  ON public.adapto_scheduled_messages (locked_at)
  WHERE status = 'sending';

DROP TRIGGER IF EXISTS set_updated_at ON public.adapto_scheduled_messages;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.adapto_scheduled_messages
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.adapto_scheduled_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adapto_scheduled_messages_select ON public.adapto_scheduled_messages;
CREATE POLICY adapto_scheduled_messages_select ON public.adapto_scheduled_messages
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS adapto_scheduled_messages_insert ON public.adapto_scheduled_messages;
CREATE POLICY adapto_scheduled_messages_insert ON public.adapto_scheduled_messages
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_scheduled_messages_update ON public.adapto_scheduled_messages;
CREATE POLICY adapto_scheduled_messages_update ON public.adapto_scheduled_messages
  FOR UPDATE USING (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_scheduled_messages_delete ON public.adapto_scheduled_messages;
CREATE POLICY adapto_scheduled_messages_delete ON public.adapto_scheduled_messages
  FOR DELETE USING (is_account_member(account_id, 'agent'));

-- ============================================================
-- 3. AMPLIAR CHECK CONSTRAINT DE `notifications.type`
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
        'scheduled_message_failed'
      )
    );
END $$;

-- ============================================================
-- 4. PUBLICAR NO SUPABASE REALTIME (IDEMPOTENTE)
-- ============================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'adapto_agenda_events'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.adapto_agenda_events;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'adapto_scheduled_messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.adapto_scheduled_messages;
  END IF;
END $$;
