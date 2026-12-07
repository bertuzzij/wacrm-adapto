-- ============================================================
-- 090_multichannel_instagram.sql
--
-- Fundação Multi-Channel isolada + módulo Instagram (DMs e
-- Comentários via Composio OAuth) sem impactar tabelas ou
-- índices existentes do WhatsApp.
--
-- O que esta migration cria:
--   1. `public.adapto_channel_connections`: conexões de canais
--      externos por conta (Composio OAuth / futuros provedores),
--      guardando apenas metadados — nunca segredos no navegador.
--   2. `public.adapto_contact_identities`: vínculo N:1 entre
--      identidades externas (ex.: IGSID/@usuario do Instagram)
--      e `public.contacts`.
--   3. `public.adapto_instagram_conversations`: threads de DM
--      do Instagram isoladas da inbox de WhatsApp.
--   4. `public.adapto_instagram_messages`: mensagens das DMs.
--   5. `public.adapto_instagram_comments`: comentários de posts
--      e reels sincronizados para resposta humana.
--   6. RLS por `account_id` + publicação no Supabase Realtime.
--
-- Idempotente — seguro re-executar.
-- ============================================================

-- ============================================================
-- 1. CONEXÕES DE CANAIS (MULTI-CHANNEL)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.adapto_channel_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  channel TEXT NOT NULL
    CHECK (channel IN ('instagram', 'messenger', 'gmail', 'slack', 'telegram', 'other')),
  provider TEXT NOT NULL DEFAULT 'composio'
    CHECK (provider IN ('composio', 'meta_direct', 'custom')),
  status TEXT NOT NULL DEFAULT 'disconnected'
    CHECK (status IN ('pending', 'connected', 'disconnected', 'error')),
  composio_entity_id TEXT,
  composio_connected_account_id TEXT,
  composio_auth_config_id TEXT,
  external_account_id TEXT,
  display_name TEXT,
  username TEXT,
  avatar_url TEXT,
  settings JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(settings) = 'object'),
  last_synced_at TIMESTAMPTZ,
  last_error TEXT,
  connected_at TIMESTAMPTZ,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, channel, provider)
);

COMMENT ON TABLE public.adapto_channel_connections IS
  'Conexões multi-channel da conta (ex.: Instagram via Composio OAuth). Guarda apenas identificadores e metadados; tokens ficam gerenciados no provedor.';

CREATE INDEX IF NOT EXISTS idx_adapto_channel_connections_account
  ON public.adapto_channel_connections (account_id, channel);

CREATE INDEX IF NOT EXISTS idx_adapto_channel_connections_composio_id
  ON public.adapto_channel_connections (composio_connected_account_id)
  WHERE composio_connected_account_id IS NOT NULL;

DROP TRIGGER IF EXISTS set_updated_at ON public.adapto_channel_connections;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.adapto_channel_connections
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.adapto_channel_connections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adapto_channel_connections_select ON public.adapto_channel_connections;
CREATE POLICY adapto_channel_connections_select ON public.adapto_channel_connections
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS adapto_channel_connections_insert ON public.adapto_channel_connections;
CREATE POLICY adapto_channel_connections_insert ON public.adapto_channel_connections
  FOR INSERT WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS adapto_channel_connections_update ON public.adapto_channel_connections;
CREATE POLICY adapto_channel_connections_update ON public.adapto_channel_connections
  FOR UPDATE USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS adapto_channel_connections_delete ON public.adapto_channel_connections;
CREATE POLICY adapto_channel_connections_delete ON public.adapto_channel_connections
  FOR DELETE USING (is_account_member(account_id, 'admin'));

-- ============================================================
-- 2. IDENTIDADES EXTERNAS DE CONTATO (MULTI-CHANNEL)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.adapto_contact_identities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  channel TEXT NOT NULL
    CHECK (channel IN ('instagram', 'messenger', 'gmail', 'slack', 'telegram', 'other')),
  external_user_id TEXT NOT NULL,
  username TEXT,
  display_name TEXT,
  avatar_url TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, channel, external_user_id)
);

COMMENT ON TABLE public.adapto_contact_identities IS
  'Mapeia identidades externas (ex.: IGSID do Instagram) para registros em public.contacts, permitindo unificar leads entre canais sem alterar a chave de telefone do WhatsApp.';

CREATE INDEX IF NOT EXISTS idx_adapto_contact_identities_contact
  ON public.adapto_contact_identities (account_id, contact_id);

DROP TRIGGER IF EXISTS set_updated_at ON public.adapto_contact_identities;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.adapto_contact_identities
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.adapto_contact_identities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adapto_contact_identities_select ON public.adapto_contact_identities;
CREATE POLICY adapto_contact_identities_select ON public.adapto_contact_identities
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS adapto_contact_identities_insert ON public.adapto_contact_identities;
CREATE POLICY adapto_contact_identities_insert ON public.adapto_contact_identities
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_contact_identities_update ON public.adapto_contact_identities;
CREATE POLICY adapto_contact_identities_update ON public.adapto_contact_identities
  FOR UPDATE USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_contact_identities_delete ON public.adapto_contact_identities;
CREATE POLICY adapto_contact_identities_delete ON public.adapto_contact_identities
  FOR DELETE USING (is_account_member(account_id, 'agent'));

-- ============================================================
-- 3. CONVERSAS DE DM DO INSTAGRAM (ISOLADAS DO WHATSAPP)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.adapto_instagram_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  channel_connection_id UUID REFERENCES public.adapto_channel_connections(id) ON DELETE SET NULL,
  external_thread_id TEXT NOT NULL,
  participant_ig_id TEXT NOT NULL,
  participant_username TEXT,
  participant_name TEXT,
  participant_avatar_url TEXT,
  contact_id UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'pending', 'closed')),
  assigned_agent_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  unread_count INTEGER NOT NULL DEFAULT 0 CHECK (unread_count >= 0),
  last_message_text TEXT,
  last_message_at TIMESTAMPTZ,
  last_inbound_at TIMESTAMPTZ,
  last_reply_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, external_thread_id)
);

COMMENT ON TABLE public.adapto_instagram_conversations IS
  'Conversas de Direct Message (DM) do Instagram. Mantidas separadas de public.conversations para garantir zero impacto na inbox e métricas do WhatsApp.';

CREATE INDEX IF NOT EXISTS idx_adapto_ig_conv_account_last_msg
  ON public.adapto_instagram_conversations (account_id, last_message_at DESC NULLS LAST);

CREATE INDEX IF NOT EXISTS idx_adapto_ig_conv_account_status
  ON public.adapto_instagram_conversations (account_id, status);

CREATE INDEX IF NOT EXISTS idx_adapto_ig_conv_participant
  ON public.adapto_instagram_conversations (account_id, participant_ig_id);

CREATE INDEX IF NOT EXISTS idx_adapto_ig_conv_contact
  ON public.adapto_instagram_conversations (account_id, contact_id)
  WHERE contact_id IS NOT NULL;

DROP TRIGGER IF EXISTS set_updated_at ON public.adapto_instagram_conversations;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.adapto_instagram_conversations
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.adapto_instagram_conversations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adapto_ig_conv_select ON public.adapto_instagram_conversations;
CREATE POLICY adapto_ig_conv_select ON public.adapto_instagram_conversations
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS adapto_ig_conv_insert ON public.adapto_instagram_conversations;
CREATE POLICY adapto_ig_conv_insert ON public.adapto_instagram_conversations
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_ig_conv_update ON public.adapto_instagram_conversations;
CREATE POLICY adapto_ig_conv_update ON public.adapto_instagram_conversations
  FOR UPDATE USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_ig_conv_delete ON public.adapto_instagram_conversations;
CREATE POLICY adapto_ig_conv_delete ON public.adapto_instagram_conversations
  FOR DELETE USING (is_account_member(account_id, 'admin'));

-- ============================================================
-- 4. MENSAGENS DE DM DO INSTAGRAM
-- ============================================================
CREATE TABLE IF NOT EXISTS public.adapto_instagram_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.adapto_instagram_conversations(id) ON DELETE CASCADE,
  external_message_id TEXT,
  sender_type TEXT NOT NULL CHECK (sender_type IN ('customer', 'agent')),
  sender_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  sender_name TEXT,
  content_type TEXT NOT NULL DEFAULT 'text'
    CHECK (content_type IN ('text', 'image', 'video', 'audio', 'story_reply', 'share', 'unsupported')),
  content_text TEXT,
  media_url TEXT,
  media_type TEXT,
  status TEXT NOT NULL DEFAULT 'sent'
    CHECK (status IN ('sending', 'sent', 'delivered', 'read', 'failed')),
  error_message TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object'),
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.adapto_instagram_messages IS
  'Mensagens sincronizadas e enviadas nas conversas de DM do Instagram.';

CREATE UNIQUE INDEX IF NOT EXISTS idx_adapto_ig_msg_account_external_id
  ON public.adapto_instagram_messages (account_id, external_message_id)
  WHERE external_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_adapto_ig_msg_conversation_sent
  ON public.adapto_instagram_messages (conversation_id, sent_at ASC, created_at ASC);

ALTER TABLE public.adapto_instagram_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adapto_ig_msg_select ON public.adapto_instagram_messages;
CREATE POLICY adapto_ig_msg_select ON public.adapto_instagram_messages
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS adapto_ig_msg_insert ON public.adapto_instagram_messages;
CREATE POLICY adapto_ig_msg_insert ON public.adapto_instagram_messages
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_ig_msg_update ON public.adapto_instagram_messages;
CREATE POLICY adapto_ig_msg_update ON public.adapto_instagram_messages
  FOR UPDATE USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_ig_msg_delete ON public.adapto_instagram_messages;
CREATE POLICY adapto_ig_msg_delete ON public.adapto_instagram_messages
  FOR DELETE USING (is_account_member(account_id, 'admin'));

-- ============================================================
-- 5. COMENTÁRIOS EM POSTS E REELS DO INSTAGRAM
-- ============================================================
CREATE TABLE IF NOT EXISTS public.adapto_instagram_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  channel_connection_id UUID REFERENCES public.adapto_channel_connections(id) ON DELETE SET NULL,
  media_id TEXT NOT NULL,
  media_caption TEXT,
  media_permalink TEXT,
  media_thumbnail_url TEXT,
  media_type TEXT,
  comment_id TEXT NOT NULL,
  parent_comment_id TEXT,
  author_ig_id TEXT,
  author_username TEXT,
  text TEXT NOT NULL,
  contact_id UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  is_from_business BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'replied', 'ignored', 'deleted')),
  reply_text TEXT,
  reply_comment_id TEXT,
  replied_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  replied_at TIMESTAMPTZ,
  commented_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, comment_id)
);

COMMENT ON TABLE public.adapto_instagram_comments IS
  'Comentários em posts e reels do Instagram sincronizados via Composio para acompanhamento e resposta humana.';

CREATE INDEX IF NOT EXISTS idx_adapto_ig_comments_account_status
  ON public.adapto_instagram_comments (account_id, status, commented_at DESC);

CREATE INDEX IF NOT EXISTS idx_adapto_ig_comments_account_media
  ON public.adapto_instagram_comments (account_id, media_id, commented_at DESC);

DROP TRIGGER IF EXISTS set_updated_at ON public.adapto_instagram_comments;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.adapto_instagram_comments
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.adapto_instagram_comments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adapto_ig_comments_select ON public.adapto_instagram_comments;
CREATE POLICY adapto_ig_comments_select ON public.adapto_instagram_comments
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS adapto_ig_comments_insert ON public.adapto_instagram_comments;
CREATE POLICY adapto_ig_comments_insert ON public.adapto_instagram_comments
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_ig_comments_update ON public.adapto_instagram_comments;
CREATE POLICY adapto_ig_comments_update ON public.adapto_instagram_comments
  FOR UPDATE USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_ig_comments_delete ON public.adapto_instagram_comments;
CREATE POLICY adapto_ig_comments_delete ON public.adapto_instagram_comments
  FOR DELETE USING (is_account_member(account_id, 'admin'));

-- ============================================================
-- 6. PUBLICAR NO SUPABASE REALTIME (IDEMPOTENTE)
-- ============================================================
DO $$
DECLARE
  v_table TEXT;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'adapto_channel_connections',
    'adapto_instagram_conversations',
    'adapto_instagram_messages',
    'adapto_instagram_comments'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = v_table
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_table);
    END IF;
  END LOOP;
END $$;
