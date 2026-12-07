-- ============================================================
-- 089_ai_orchestration.sql
--
-- Orquestração Multi-Agente de IA, Regras de Roteamento e
-- Política de Fallback para o módulo Agentes de IA.
--
-- O que esta migration cria:
--   1. `public.adapto_ai_agents` — agentes especialistas de IA
--      por conta (prompt próprio, override de modelo, filtro da
--      base de conhecimento, handoff humano próprio e tags CRM).
--   2. `public.adapto_ai_routing_rules` — regras priorizadas de
--      roteamento (intenção IA, palavras-chave ou tag do contato)
--      direcionando para agente especialista IA, atendente humano
--      específico ou fila humana.
--   3. `public.adapto_ai_routing_settings` — configuração global
--      de orquestração e política de fallback em 4 níveis por conta
--      (1 linha por conta; inicia desativada por compatibilidade).
--   4. `public.adapto_ai_conversation_state` — estado de roteamento
--      por conversa (agente ativo, última regra, histórico JSONB).
--   5. RPCs `SECURITY INVOKER` para busca híbrida (semântica + FTS)
--      filtrada por subconjunto de documentos da Base de Conhecimento.
--
-- Idempotente — seguro re-executar.
-- ============================================================

-- ============================================================
-- 1. Agentes Especialistas de IA
-- ============================================================
CREATE TABLE IF NOT EXISTS public.adapto_ai_agents (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id             UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name                   TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  slug                   TEXT NOT NULL CHECK (char_length(trim(slug)) > 0),
  description            TEXT NOT NULL DEFAULT '',
  system_prompt          TEXT NOT NULL DEFAULT '',
  include_global_context BOOLEAN NOT NULL DEFAULT true,
  model_override         TEXT,
  kb_mode                TEXT NOT NULL DEFAULT 'all'
                           CHECK (kb_mode IN ('all', 'selected', 'none')),
  kb_document_ids        UUID[] NOT NULL DEFAULT '{}',
  handoff_agent_id       UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  handoff_message        TEXT,
  apply_tag_ids          UUID[] NOT NULL DEFAULT '{}',
  max_replies            INTEGER CHECK (max_replies IS NULL OR max_replies BETWEEN 1 AND 50),
  can_transfer_to_agents BOOLEAN NOT NULL DEFAULT true,
  is_default             BOOLEAN NOT NULL DEFAULT false,
  is_active              BOOLEAN NOT NULL DEFAULT true,
  sort_order             INTEGER NOT NULL DEFAULT 0,
  created_by             UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, slug)
);

COMMENT ON TABLE public.adapto_ai_agents IS
  'Agentes especialistas de IA configuráveis por conta para atendimento segmentado.';

CREATE INDEX IF NOT EXISTS idx_adapto_ai_agents_account_sort
  ON public.adapto_ai_agents (account_id, sort_order, created_at);

DROP TRIGGER IF EXISTS set_updated_at ON public.adapto_ai_agents;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.adapto_ai_agents
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.adapto_ai_agents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adapto_ai_agents_select ON public.adapto_ai_agents;
CREATE POLICY adapto_ai_agents_select ON public.adapto_ai_agents
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS adapto_ai_agents_insert ON public.adapto_ai_agents;
CREATE POLICY adapto_ai_agents_insert ON public.adapto_ai_agents
  FOR INSERT WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS adapto_ai_agents_update ON public.adapto_ai_agents;
CREATE POLICY adapto_ai_agents_update ON public.adapto_ai_agents
  FOR UPDATE USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS adapto_ai_agents_delete ON public.adapto_ai_agents;
CREATE POLICY adapto_ai_agents_delete ON public.adapto_ai_agents
  FOR DELETE USING (is_account_member(account_id, 'admin'));

-- ============================================================
-- 2. Regras de Roteamento
-- ============================================================
CREATE TABLE IF NOT EXISTS public.adapto_ai_routing_rules (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id            UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name                  TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  priority              INTEGER NOT NULL DEFAULT 0,
  is_active             BOOLEAN NOT NULL DEFAULT true,
  match_type            TEXT NOT NULL CHECK (match_type IN ('intent', 'keyword', 'tag')),
  intent_description    TEXT,
  keywords              TEXT[] NOT NULL DEFAULT '{}',
  required_tag_ids      UUID[] NOT NULL DEFAULT '{}',
  target_type           TEXT NOT NULL CHECK (target_type IN ('ai_agent', 'human_agent', 'human_queue')),
  target_ai_agent_id    UUID REFERENCES public.adapto_ai_agents(id) ON DELETE SET NULL,
  target_human_agent_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  apply_tag_ids         UUID[] NOT NULL DEFAULT '{}',
  handoff_message       TEXT,
  override_active_agent BOOLEAN NOT NULL DEFAULT true,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.adapto_ai_routing_rules IS
  'Regras priorizadas que roteiam conversas para agentes de IA especialistas ou diretamente para atendentes humanos/fila.';

CREATE INDEX IF NOT EXISTS idx_adapto_ai_routing_rules_account_priority
  ON public.adapto_ai_routing_rules (account_id, priority, created_at);

DROP TRIGGER IF EXISTS set_updated_at ON public.adapto_ai_routing_rules;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.adapto_ai_routing_rules
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.adapto_ai_routing_rules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adapto_ai_routing_rules_select ON public.adapto_ai_routing_rules;
CREATE POLICY adapto_ai_routing_rules_select ON public.adapto_ai_routing_rules
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS adapto_ai_routing_rules_insert ON public.adapto_ai_routing_rules;
CREATE POLICY adapto_ai_routing_rules_insert ON public.adapto_ai_routing_rules
  FOR INSERT WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS adapto_ai_routing_rules_update ON public.adapto_ai_routing_rules;
CREATE POLICY adapto_ai_routing_rules_update ON public.adapto_ai_routing_rules
  FOR UPDATE USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS adapto_ai_routing_rules_delete ON public.adapto_ai_routing_rules;
CREATE POLICY adapto_ai_routing_rules_delete ON public.adapto_ai_routing_rules
  FOR DELETE USING (is_account_member(account_id, 'admin'));

-- ============================================================
-- 3. Configuração de Orquestração & Política de Fallback
-- ============================================================
CREATE TABLE IF NOT EXISTS public.adapto_ai_routing_settings (
  id                             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id                     UUID NOT NULL UNIQUE REFERENCES public.accounts(id) ON DELETE CASCADE,
  is_enabled                     BOOLEAN NOT NULL DEFAULT false,
  router_model_override          TEXT,
  sticky_agent                   BOOLEAN NOT NULL DEFAULT true,
  re_evaluate_intent_every_turn  BOOLEAN NOT NULL DEFAULT false,
  no_match_action                TEXT NOT NULL DEFAULT 'default_agent'
                                   CHECK (no_match_action IN ('default_agent', 'legacy_prompt', 'handoff_human')),
  fallback_ai_agent_id           UUID REFERENCES public.adapto_ai_agents(id) ON DELETE SET NULL,
  fallback_human_agent_id        UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  handoff_fallback_message       TEXT,
  on_limit_reached_action        TEXT NOT NULL DEFAULT 'silent_pause'
                                   CHECK (on_limit_reached_action IN ('silent_pause', 'handoff_with_message')),
  limit_reached_message          TEXT,
  on_error_action                TEXT NOT NULL DEFAULT 'silent'
                                   CHECK (on_error_action IN ('silent', 'handoff_with_message')),
  error_fallback_message         TEXT,
  fallback_model                 TEXT,
  created_at                     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.adapto_ai_routing_settings IS
  'Configurações da orquestração multi-agente e política de fallback em 4 níveis por conta.';

DROP TRIGGER IF EXISTS set_updated_at ON public.adapto_ai_routing_settings;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.adapto_ai_routing_settings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.adapto_ai_routing_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adapto_ai_routing_settings_select ON public.adapto_ai_routing_settings;
CREATE POLICY adapto_ai_routing_settings_select ON public.adapto_ai_routing_settings
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS adapto_ai_routing_settings_insert ON public.adapto_ai_routing_settings;
CREATE POLICY adapto_ai_routing_settings_insert ON public.adapto_ai_routing_settings
  FOR INSERT WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS adapto_ai_routing_settings_update ON public.adapto_ai_routing_settings;
CREATE POLICY adapto_ai_routing_settings_update ON public.adapto_ai_routing_settings
  FOR UPDATE USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS adapto_ai_routing_settings_delete ON public.adapto_ai_routing_settings;
CREATE POLICY adapto_ai_routing_settings_delete ON public.adapto_ai_routing_settings
  FOR DELETE USING (is_account_member(account_id, 'admin'));

-- ============================================================
-- 4. Estado de Roteamento por Conversa
-- ============================================================
CREATE TABLE IF NOT EXISTS public.adapto_ai_conversation_state (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id   UUID NOT NULL UNIQUE REFERENCES public.conversations(id) ON DELETE CASCADE,
  active_agent_id   UUID REFERENCES public.adapto_ai_agents(id) ON DELETE SET NULL,
  last_rule_id      UUID REFERENCES public.adapto_ai_routing_rules(id) ON DELETE SET NULL,
  last_route_reason TEXT,
  routing_history   JSONB NOT NULL DEFAULT '[]'::jsonb
                      CHECK (jsonb_typeof(routing_history) = 'array'),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.adapto_ai_conversation_state IS
  'Registra o agente especialista de IA ativo em cada conversa e o histórico recente de roteamento/transferências.';

CREATE INDEX IF NOT EXISTS idx_adapto_ai_conv_state_account
  ON public.adapto_ai_conversation_state (account_id);

DROP TRIGGER IF EXISTS set_updated_at ON public.adapto_ai_conversation_state;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.adapto_ai_conversation_state
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.adapto_ai_conversation_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adapto_ai_conv_state_select ON public.adapto_ai_conversation_state;
CREATE POLICY adapto_ai_conv_state_select ON public.adapto_ai_conversation_state
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS adapto_ai_conv_state_insert ON public.adapto_ai_conversation_state;
CREATE POLICY adapto_ai_conv_state_insert ON public.adapto_ai_conversation_state
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_ai_conv_state_update ON public.adapto_ai_conversation_state;
CREATE POLICY adapto_ai_conv_state_update ON public.adapto_ai_conversation_state
  FOR UPDATE USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS adapto_ai_conv_state_delete ON public.adapto_ai_conversation_state;
CREATE POLICY adapto_ai_conv_state_delete ON public.adapto_ai_conversation_state
  FOR DELETE USING (is_account_member(account_id, 'agent'));

-- ============================================================
-- 5. RPCs de Base de Conhecimento Filtrada por Documentos
--    (SECURITY INVOKER — respeita RLS de ai_knowledge_chunks)
-- ============================================================
CREATE OR REPLACE FUNCTION public.adapto_match_ai_knowledge_fts_scoped(
  p_account_id   UUID,
  p_query        TEXT,
  p_document_ids UUID[],
  p_match_count  INTEGER
)
RETURNS TABLE (id UUID, content TEXT, rank REAL) AS $$
  SELECT c.id,
         c.content,
         ts_rank(c.fts, plainto_tsquery('simple', p_query)) AS rank
  FROM public.ai_knowledge_chunks c
  WHERE c.account_id = p_account_id
    AND c.document_id = ANY(p_document_ids)
    AND c.fts @@ plainto_tsquery('simple', p_query)
  ORDER BY rank DESC
  LIMIT GREATEST(p_match_count, 0);
$$ LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public;

CREATE OR REPLACE FUNCTION public.adapto_match_ai_knowledge_semantic_scoped(
  p_account_id      UUID,
  p_query_embedding TEXT,
  p_document_ids    UUID[],
  p_match_count     INTEGER
)
RETURNS TABLE (id UUID, content TEXT, distance REAL) AS $$
  SELECT c.id,
         c.content,
         (c.embedding <=> p_query_embedding::vector(1536)) AS distance
  FROM public.ai_knowledge_chunks c
  WHERE c.account_id = p_account_id
    AND c.document_id = ANY(p_document_ids)
    AND c.embedding IS NOT NULL
  ORDER BY c.embedding <=> p_query_embedding::vector(1536)
  LIMIT GREATEST(p_match_count, 0);
$$ LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public;

REVOKE ALL ON FUNCTION public.adapto_match_ai_knowledge_fts_scoped(UUID, TEXT, UUID[], INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.adapto_match_ai_knowledge_fts_scoped(UUID, TEXT, UUID[], INTEGER) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.adapto_match_ai_knowledge_semantic_scoped(UUID, TEXT, UUID[], INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.adapto_match_ai_knowledge_semantic_scoped(UUID, TEXT, UUID[], INTEGER) TO authenticated, service_role;
