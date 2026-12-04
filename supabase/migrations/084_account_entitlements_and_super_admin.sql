-- ============================================================
-- 081_account_entitlements_and_super_admin.sql
--
-- Modularização do CRM em 3 pacotes ('basic', 'intermediate',
-- 'complete') + overrides individuais por módulo (`module_overrides`),
-- administrados pelo painel de Super Admin (/super-admin).
--
-- O que esta migration faz:
--   1. Cria `adapto_account_entitlements` (1:1 com `accounts`).
--      - Contas já existentes recebem backfill com `plan = 'complete'`
--        para preservar 100% de compatibilidade em instalações ativas.
--      - RLS: membros da conta podem ler (`SELECT`) apenas a própria
--        linha; nenhuma escrita é permitida via `authenticated`/`anon`
--        (somente `service_role` / rotas do Super Admin).
--   2. Cria a função `public.account_has_module(account_id, module_key)`
--      (STABLE SECURITY DEFINER) espelhando exatamente `PLAN_DEFAULTS` +
--      `module_overrides` de `src/adapto/entitlements/modules.ts`.
--   3. Adiciona policies PostgreSQL `AS RESTRICTIVE` nas tabelas dos
--      módulos controláveis, sem alterar nem remover nenhuma policy
--      permissiva do upstream.
--
-- Idempotente — seguro re-executar.
-- ============================================================

-- ============================================================
-- 1. TABELA DE ENTITLEMENTS POR CONTA
-- ============================================================
CREATE TABLE IF NOT EXISTS public.adapto_account_entitlements (
  account_id UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  plan TEXT NOT NULL DEFAULT 'basic'
    CHECK (plan IN ('basic', 'intermediate', 'complete')),
  module_overrides JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(module_overrides) = 'object'),
  notes TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.adapto_account_entitlements IS
  'Plano contratado (basic/intermediate/complete) e overrides individuais de módulos por conta, geridos pelo Super Admin.';

DROP TRIGGER IF EXISTS set_updated_at ON public.adapto_account_entitlements;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.adapto_account_entitlements
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Backfill seguro: contas que já existiam antes desta migration mantêm tudo liberado.
INSERT INTO public.adapto_account_entitlements (account_id, plan)
SELECT id, 'complete'
FROM public.accounts
ON CONFLICT (account_id) DO NOTHING;

ALTER TABLE public.adapto_account_entitlements ENABLE ROW LEVEL SECURITY;

-- Leitura: qualquer membro da conta pode ler seu próprio plano/módulos.
-- Escrita: nenhuma policy para authenticated/anon — somente service_role.
DROP POLICY IF EXISTS adapto_account_entitlements_select ON public.adapto_account_entitlements;
CREATE POLICY adapto_account_entitlements_select
  ON public.adapto_account_entitlements
  FOR SELECT
  TO authenticated
  USING (is_account_member(account_id));

-- ============================================================
-- 2. HELPER SQL: account_has_module(account_id, module_key)
-- ============================================================
CREATE OR REPLACE FUNCTION public.account_has_module(
  target_account_id UUID,
  module_key TEXT
) RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan TEXT;
  v_overrides JSONB;
  v_override_raw JSONB;
BEGIN
  IF target_account_id IS NULL OR module_key IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT e.plan, e.module_overrides
  INTO v_plan, v_overrides
  FROM public.adapto_account_entitlements e
  WHERE e.account_id = target_account_id;

  -- Fail-closed para contas novas que ainda não tenham linha gravada.
  IF v_plan IS NULL THEN
    v_plan := 'basic';
    v_overrides := '{}'::jsonb;
  END IF;

  -- 1. Override explícito booleano tem precedência sobre o plano.
  IF v_overrides IS NOT NULL AND (v_overrides ? module_key) THEN
    v_override_raw := v_overrides -> module_key;
    IF jsonb_typeof(v_override_raw) = 'boolean' THEN
      RETURN (v_override_raw #>> '{}')::boolean;
    END IF;
  END IF;

  -- 2. Padrão do plano (espelha PLAN_DEFAULTS em src/adapto/entitlements/modules.ts).
  IF v_plan = 'complete' THEN
    RETURN module_key IN (
      'pipelines',
      'broadcasts',
      'templates',
      'automations',
      'flows',
      'ai_agents',
      'api'
    );
  ELSIF v_plan = 'intermediate' THEN
    RETURN module_key IN (
      'pipelines',
      'broadcasts',
      'templates'
    );
  ELSE
    -- basic: apenas módulos core (dashboard, inbox, notifications, contacts, errors)
    RETURN FALSE;
  END IF;
END;
$$;

ALTER FUNCTION public.account_has_module(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.account_has_module(UUID, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.account_has_module(UUID, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.account_has_module(UUID, TEXT) TO authenticated, service_role;

-- ============================================================
-- 3. RLS RESTRICTIVE NAS TABELAS MODULARES
--
-- Policies `AS RESTRICTIVE` são combinadas com AND sobre todas as
-- policies permissivas do upstream, sem alterar nenhuma delas.
-- `service_role` continua ignorando RLS (webhooks, crons, Super Admin).
-- ============================================================

-- ---- pipelines ----
DROP POLICY IF EXISTS adapto_module_pipelines_restrictive ON public.pipelines;
CREATE POLICY adapto_module_pipelines_restrictive
  ON public.pipelines AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.account_has_module(account_id, 'pipelines'))
  WITH CHECK (public.account_has_module(account_id, 'pipelines'));

DROP POLICY IF EXISTS adapto_module_pipeline_stages_restrictive ON public.pipeline_stages;
CREATE POLICY adapto_module_pipeline_stages_restrictive
  ON public.pipeline_stages AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.pipelines p
      WHERE p.id = pipeline_stages.pipeline_id
        AND public.account_has_module(p.account_id, 'pipelines')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.pipelines p
      WHERE p.id = pipeline_stages.pipeline_id
        AND public.account_has_module(p.account_id, 'pipelines')
    )
  );

DROP POLICY IF EXISTS adapto_module_deals_restrictive ON public.deals;
CREATE POLICY adapto_module_deals_restrictive
  ON public.deals AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.account_has_module(account_id, 'pipelines'))
  WITH CHECK (public.account_has_module(account_id, 'pipelines'));

-- ---- broadcasts ----
DROP POLICY IF EXISTS adapto_module_broadcasts_restrictive ON public.broadcasts;
CREATE POLICY adapto_module_broadcasts_restrictive
  ON public.broadcasts AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.account_has_module(account_id, 'broadcasts'))
  WITH CHECK (public.account_has_module(account_id, 'broadcasts'));

DROP POLICY IF EXISTS adapto_module_broadcast_recipients_restrictive ON public.broadcast_recipients;
CREATE POLICY adapto_module_broadcast_recipients_restrictive
  ON public.broadcast_recipients AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.broadcasts b
      WHERE b.id = broadcast_recipients.broadcast_id
        AND public.account_has_module(b.account_id, 'broadcasts')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.broadcasts b
      WHERE b.id = broadcast_recipients.broadcast_id
        AND public.account_has_module(b.account_id, 'broadcasts')
    )
  );

-- ---- templates ----
DROP POLICY IF EXISTS adapto_module_message_templates_restrictive ON public.message_templates;
CREATE POLICY adapto_module_message_templates_restrictive
  ON public.message_templates AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.account_has_module(account_id, 'templates'))
  WITH CHECK (public.account_has_module(account_id, 'templates'));

-- ---- automations ----
DROP POLICY IF EXISTS adapto_module_automations_restrictive ON public.automations;
CREATE POLICY adapto_module_automations_restrictive
  ON public.automations AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.account_has_module(account_id, 'automations'))
  WITH CHECK (public.account_has_module(account_id, 'automations'));

DROP POLICY IF EXISTS adapto_module_automation_steps_restrictive ON public.automation_steps;
CREATE POLICY adapto_module_automation_steps_restrictive
  ON public.automation_steps AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.automations a
      WHERE a.id = automation_steps.automation_id
        AND public.account_has_module(a.account_id, 'automations')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.automations a
      WHERE a.id = automation_steps.automation_id
        AND public.account_has_module(a.account_id, 'automations')
    )
  );

DROP POLICY IF EXISTS adapto_module_automation_logs_restrictive ON public.automation_logs;
CREATE POLICY adapto_module_automation_logs_restrictive
  ON public.automation_logs AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.account_has_module(account_id, 'automations'))
  WITH CHECK (public.account_has_module(account_id, 'automations'));

DROP POLICY IF EXISTS adapto_module_automation_pending_restrictive ON public.automation_pending_executions;
CREATE POLICY adapto_module_automation_pending_restrictive
  ON public.automation_pending_executions AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.account_has_module(account_id, 'automations'))
  WITH CHECK (public.account_has_module(account_id, 'automations'));

-- ---- flows ----
DROP POLICY IF EXISTS adapto_module_flows_restrictive ON public.flows;
CREATE POLICY adapto_module_flows_restrictive
  ON public.flows AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.account_has_module(account_id, 'flows'))
  WITH CHECK (public.account_has_module(account_id, 'flows'));

DROP POLICY IF EXISTS adapto_module_flow_nodes_restrictive ON public.flow_nodes;
CREATE POLICY adapto_module_flow_nodes_restrictive
  ON public.flow_nodes AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.flows f
      WHERE f.id = flow_nodes.flow_id
        AND public.account_has_module(f.account_id, 'flows')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.flows f
      WHERE f.id = flow_nodes.flow_id
        AND public.account_has_module(f.account_id, 'flows')
    )
  );

DROP POLICY IF EXISTS adapto_module_flow_runs_restrictive ON public.flow_runs;
CREATE POLICY adapto_module_flow_runs_restrictive
  ON public.flow_runs AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.account_has_module(account_id, 'flows'))
  WITH CHECK (public.account_has_module(account_id, 'flows'));

DROP POLICY IF EXISTS adapto_module_flow_run_events_restrictive ON public.flow_run_events;
CREATE POLICY adapto_module_flow_run_events_restrictive
  ON public.flow_run_events AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.flow_runs r
      WHERE r.id = flow_run_events.flow_run_id
        AND public.account_has_module(r.account_id, 'flows')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.flow_runs r
      WHERE r.id = flow_run_events.flow_run_id
        AND public.account_has_module(r.account_id, 'flows')
    )
  );

-- ---- ai_agents ----
DROP POLICY IF EXISTS adapto_module_ai_configs_restrictive ON public.ai_configs;
CREATE POLICY adapto_module_ai_configs_restrictive
  ON public.ai_configs AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.account_has_module(account_id, 'ai_agents'))
  WITH CHECK (public.account_has_module(account_id, 'ai_agents'));

DROP POLICY IF EXISTS adapto_module_ai_knowledge_docs_restrictive ON public.ai_knowledge_documents;
CREATE POLICY adapto_module_ai_knowledge_docs_restrictive
  ON public.ai_knowledge_documents AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.account_has_module(account_id, 'ai_agents'))
  WITH CHECK (public.account_has_module(account_id, 'ai_agents'));

DROP POLICY IF EXISTS adapto_module_ai_knowledge_chunks_restrictive ON public.ai_knowledge_chunks;
CREATE POLICY adapto_module_ai_knowledge_chunks_restrictive
  ON public.ai_knowledge_chunks AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.account_has_module(account_id, 'ai_agents'))
  WITH CHECK (public.account_has_module(account_id, 'ai_agents'));

DROP POLICY IF EXISTS adapto_module_ai_usage_log_restrictive ON public.ai_usage_log;
CREATE POLICY adapto_module_ai_usage_log_restrictive
  ON public.ai_usage_log AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.account_has_module(account_id, 'ai_agents'))
  WITH CHECK (public.account_has_module(account_id, 'ai_agents'));

-- ---- api ----
DROP POLICY IF EXISTS adapto_module_api_keys_restrictive ON public.api_keys;
CREATE POLICY adapto_module_api_keys_restrictive
  ON public.api_keys AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.account_has_module(account_id, 'api'))
  WITH CHECK (public.account_has_module(account_id, 'api'));

DROP POLICY IF EXISTS adapto_module_webhook_endpoints_restrictive ON public.webhook_endpoints;
CREATE POLICY adapto_module_webhook_endpoints_restrictive
  ON public.webhook_endpoints AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.account_has_module(account_id, 'api'))
  WITH CHECK (public.account_has_module(account_id, 'api'));
