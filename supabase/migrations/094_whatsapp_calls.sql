-- =====================================================================
-- 094_whatsapp_calls.sql
-- Ligações de voz/vídeo do WhatsApp via AstraCalls no CRM:
--  1) public.adapto_whatsapp_calls (estado em tempo real + histórico + gravação)
--  2) Bucket privado storage.buckets('call-recordings') para MP3/MP4
--  3) Publicação no supabase_realtime + atualização de redeem_invitation
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.adapto_whatsapp_calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  contact_id UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  astra_session_id TEXT NOT NULL,
  astra_call_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  call_type TEXT NOT NULL DEFAULT 'voice' CHECK (call_type IN ('voice', 'video')),
  peer_phone TEXT NOT NULL,
  peer_name TEXT,
  status TEXT NOT NULL CHECK (
    status IN (
      'ringing',
      'dialing',
      'active',
      'on_hold',
      'reconnecting',
      'ended',
      'missed',
      'rejected',
      'auto_rejected',
      'failed'
    )
  ),
  handled_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  answered_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  duration_seconds INTEGER,
  end_reason TEXT,
  recording_storage_path TEXT,
  recording_mime_type TEXT,
  recording_duration_seconds INTEGER,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (astra_session_id, astra_call_id)
);

CREATE INDEX IF NOT EXISTS idx_adapto_whatsapp_calls_account_started
  ON public.adapto_whatsapp_calls (account_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_adapto_whatsapp_calls_conv_started
  ON public.adapto_whatsapp_calls (conversation_id, started_at DESC)
  WHERE conversation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_adapto_whatsapp_calls_active
  ON public.adapto_whatsapp_calls (account_id, status)
  WHERE status IN ('ringing', 'dialing', 'active', 'on_hold', 'reconnecting');

CREATE OR REPLACE FUNCTION public.adapto_whatsapp_calls_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_adapto_whatsapp_calls_updated_at ON public.adapto_whatsapp_calls;
CREATE TRIGGER trg_adapto_whatsapp_calls_updated_at
  BEFORE UPDATE ON public.adapto_whatsapp_calls
  FOR EACH ROW
  EXECUTE FUNCTION public.adapto_whatsapp_calls_touch_updated_at();

ALTER TABLE public.adapto_whatsapp_calls ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Account members can view whatsapp calls" ON public.adapto_whatsapp_calls;
CREATE POLICY "Account members can view whatsapp calls"
  ON public.adapto_whatsapp_calls
  FOR SELECT
  TO authenticated
  USING (public.is_account_member(account_id, 'viewer'));

-- Escritas ficam restritas ao backend (service_role: rotas /api/adapto/calls/*,
-- ponte SSE server-side e webhook de gravação).
REVOKE INSERT, UPDATE, DELETE ON public.adapto_whatsapp_calls FROM authenticated, anon;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.adapto_whatsapp_calls;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

-- Bucket privado para gravações de chamadas (MP3/MP4).
-- Downloads são servidos exclusivamente via Signed URL emitida pelo backend
-- após validar o account_id do usuário autenticado.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'call-recordings',
  'call-recordings',
  false,
  52428800,
  ARRAY['audio/mpeg', 'audio/ogg', 'audio/mp4', 'video/mp4']
)
ON CONFLICT (id) DO NOTHING;

-- Preservar histórico de chamadas ao aceitar convite de conta.
CREATE OR REPLACE FUNCTION public.redeem_invitation(
  p_token_hash TEXT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_has_other_members BOOLEAN;
  v_has_data BOOLEAN;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, a.owner_user_id
  INTO v_old_account_id, v_old_account_owner
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = v_caller_id
  FOR UPDATE OF p, a;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF v_old_account_id = v_inv.account_id THEN
    RAISE EXCEPTION 'You are already a member of this account'
      USING ERRCODE = '23505';
  END IF;

  IF v_old_account_owner <> v_caller_id THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id
      AND user_id <> v_caller_id
  ) INTO v_has_other_members;

  IF v_has_other_members THEN
    RAISE EXCEPTION 'Your account has other members; remove them or transfer ownership before joining another account'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM contacts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_gateways WHERE account_id = v_old_account_id AND (astra_session_id IS NOT NULL OR provisioning_until > now())
    UNION ALL SELECT 1 FROM adapto_conversation_summaries WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM adapto_ai_agents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM adapto_ai_routing_rules WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM adapto_ai_routing_settings WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM adapto_ai_conversation_state WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM adapto_channel_connections WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM adapto_contact_identities WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM adapto_instagram_conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM adapto_instagram_messages WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM adapto_instagram_comments WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM adapto_whatsapp_calls WHERE account_id = v_old_account_id
    LIMIT 1
  ) INTO v_has_data;

  IF v_has_data THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = v_inv.account_id,
      account_role = v_inv.role
  WHERE user_id = v_caller_id;

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = v_caller_id
  WHERE id = v_inv.id;

  DELETE FROM accounts WHERE id = v_old_account_id;

  RETURN v_inv.account_id;
END;
$$;
