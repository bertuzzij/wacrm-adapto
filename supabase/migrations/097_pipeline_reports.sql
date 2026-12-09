-- ============================================================
-- 097_pipeline_reports.sql
--
-- Relatórios do pipeline: histórico de etapas por lead + limpeza
-- diária da etapa "Atendidos".
--
-- O QUE O OPERADOR PEDIU (e por que a tabela `deals` sozinha não
-- responde):
--   "quando atendermos um lead, no dia seguinte o pipeline dos
--    atendidos aparece limpo, e os registros ficam no relatório;
--    os que estão em andamento vão ter o registro de quando
--    entraram naquele pipeline e há quanto tempo estão lá."
--
--   `deals` guarda só a etapa ATUAL e três carimbos (`created_at`,
--   `updated_at`, `closed_at`). Não existe registro de quando o card
--   entrou em cada etapa nem de quanto tempo ficou. Sem isso, a
--   única resposta possível para "quanto tempo em Em atendimento" é
--   `updated_at`, que é reescrito pelo trigger a cada edição — e
--   mente (o painel já usa `updated_at < now() - 7 days` como
--   proxy de "parado", justamente porque não há dado melhor).
--
-- O QUE ESTA MIGRATION CRIA:
--   1. `public.adapto_deal_stage_events` — um evento por TRANSIÇÃO
--      de etapa (e por criação/arquivamento), gravado por trigger.
--      `deals.stage_id` continua sendo a verdade corrente; o log é
--      o histórico. A duração em cada etapa é `next.entered_at -
--      this.entered_at` calculada na leitura (Janela/relatório),
--      nunca gravada, para não virar dado que envelhece errado.
--   2. `pipelines.auto_archive_after_hours` + `auto_archive_stage_id`
--      — a regra de "o atendido some no dia seguinte". O padrão é
--      DESLIGADO, porque auto-arquivar cards de um pipeline que já
--      roda em produção sem aviso destruiria trabalho. O operador
--      liga em Configurações → Pipeline, escolhendo a etapa.
--      Quando ligada, o servidor (`src/adapto/pipeline-reports`)
--      roda a cada minuto: card parado há >= N horas na etapa
--      escolhida sai do quadro (`deals.archived_at`) e fica no
--      relatório com `exit_reason = 'auto_archive'`.
--   3. `deals.archived_at` / `deals.archived_from_stage_id` — o
--      "saiu do quadro mas não é won/lost". Deliberadamente NÃO
--      usa `status='won'`: 9 atendidos por dia inflariam
--      "Ganhos neste mês" e o faturamento do painel.
--   4. Estende `dashboard_overview` para ignorar arquivados nos
--      contadores do Kanban e nos KPIs. Mantém a assinatura
--      pública `dashboard_overview(INTEGER, TEXT)`.
--
-- POR QUE O CARD ARQUIVADO SAI DO KANBAN E VOLTA PELA MESMA ETAPA:
--   `archived_at` é um filtro em toda leitura de quadro. Reabrir
--   (`archived_at = NULL`) devolve o card para a etapa
--   `archived_from_stage_id` ou, se a etapa já não existir, para a
--   primeira do pipeline. O log de eventos preserva a volta.
--
-- REGRA DE NUMERAÇÃO: o upstream foi lido antes desta migration
-- (`git fetch upstream`) e está em `069_*`; `070..096` são nossos.
-- Esta é a `097`, sem colisão.
--
-- Idempotente — seguro re-executar.
-- ============================================================

-- ============================================================
-- 1. COLUNAS DE ARQUIVAMENTO EM `deals`
-- ============================================================

ALTER TABLE public.deals
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_from_stage_id UUID
    REFERENCES public.pipeline_stages(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.deals.archived_at IS
  'Quando preenchido, o card está fora do Kanban mas não é won/lost. Preenchido pela varredura diária (auto_archive) ou pelo arquivamento manual.';

COMMENT ON COLUMN public.deals.archived_from_stage_id IS
  'Etapa em que o card estava quando foi arquivado. É para onde ele volta ao ser reaberto, se a etapa ainda existir.';

-- Filtro dominante do Kanban e do relatório: "open e não arquivado".
CREATE INDEX IF NOT EXISTS idx_deals_account_open_archived
  ON public.deals (account_id, stage_id)
  WHERE archived_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_deals_account_board
  ON public.deals (account_id, pipeline_id)
  WHERE archived_at IS NULL;

-- ============================================================
-- 2. COLUNAS DE AUTO-ARQUIVAMENTO EM `pipelines`
-- ============================================================

ALTER TABLE public.pipelines
  ADD COLUMN IF NOT EXISTS auto_archive_after_hours INTEGER,
  ADD COLUMN IF NOT EXISTS auto_archive_stage_id UUID
    REFERENCES public.pipeline_stages(id) ON DELETE SET NULL;

ALTER TABLE public.pipelines
  DROP CONSTRAINT IF EXISTS pipelines_auto_archive_after_hours_range;
ALTER TABLE public.pipelines
  ADD CONSTRAINT pipelines_auto_archive_after_hours_range
  CHECK (
    auto_archive_after_hours IS NULL
    OR (auto_archive_after_hours >= 1 AND auto_archive_after_hours <= 720)
  );

COMMENT ON COLUMN public.pipelines.auto_archive_after_hours IS
  'Horas que um card pode ficar em auto_archive_stage_id antes de sair do quadro. NULL = desligado.';

COMMENT ON COLUMN public.pipelines.auto_archive_stage_id IS
  'Etapa cujos cards são arquivados automaticamente após o número de horas acima (a "Atendidos" do operador).';

-- ============================================================
-- 3. LOG DE EVENTOS DE ETAPA
-- ============================================================

CREATE TABLE IF NOT EXISTS public.adapto_deal_stage_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  deal_id UUID NOT NULL REFERENCES public.deals(id) ON DELETE CASCADE,
  pipeline_id UUID NOT NULL REFERENCES public.pipelines(id) ON DELETE CASCADE,
  -- NULL = o card não estava em etapa nenhuma (evento de criação usa
  -- a etapa de entrada em `to_stage_id`; evento de arquivamento usa
  -- `from_stage_id`).
  from_stage_id UUID REFERENCES public.pipeline_stages(id) ON DELETE SET NULL,
  to_stage_id UUID REFERENCES public.pipeline_stages(id) ON DELETE SET NULL,
  -- 'created'   — o card nasceu (pipeline-intake ou manual)
  -- 'moved'     — mudou de etapa (drag, seletor, automação)
  -- 'archived'  — saiu do quadro (varredura diária ou manual)
  -- 'reopened'  — voltou ao quadro
  -- 'closed'    — virou won/lost
  event_kind TEXT NOT NULL
    CHECK (event_kind IN ('created', 'moved', 'archived', 'reopened', 'closed')),
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  entered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  metadata JSONB
);

COMMENT ON TABLE public.adapto_deal_stage_events IS
  'Histórico de transições de etapa por negócio. Fonte dos relatórios de volume, tempo por etapa e ciclo do funil.';

CREATE INDEX IF NOT EXISTS idx_deal_stage_events_account_entered
  ON public.adapto_deal_stage_events (account_id, entered_at DESC);

CREATE INDEX IF NOT EXISTS idx_deal_stage_events_deal_entered
  ON public.adapto_deal_stage_events (deal_id, entered_at);

CREATE INDEX IF NOT EXISTS idx_deal_stage_events_stage_entered
  ON public.adapto_deal_stage_events (to_stage_id, entered_at);

ALTER TABLE public.adapto_deal_stage_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adapto_deal_stage_events_select
  ON public.adapto_deal_stage_events;
CREATE POLICY adapto_deal_stage_events_select
  ON public.adapto_deal_stage_events
  FOR SELECT USING (is_account_member(account_id));

-- Escrita é exclusivamente por trigger (SECURITY DEFINER). O cliente
-- não insere nem apaga eventos — um histórico editável não é histórico.

-- ============================================================
-- 4. TRIGGER QUE ALIMENTA O LOG
-- ============================================================
--
-- SECURITY DEFINER: o INSERT em `adapto_deal_stage_events` acontece
-- para qualquer UPDATE em `deals`, inclusive os feitos pelo webhook
-- com service-role e pelo postgrest com RLS de agente. Sem DEFINER,
-- um agente que move o card gravaria o evento? Sim — ele tem INSERT
-- por conta via RLS? Não: não há política de INSERT de propósito.
-- O DEFINER aqui é o único caminho de escrita, e ele valida a conta
-- a partir da própria linha de `deals`, não do auth.uid().
--
-- O trigger é AFTER, e isso não é preferência de estilo: em BEFORE
-- INSERT a linha de `deals` ainda não existe, e o INSERT do evento
-- morre na FK de `deal_id` (23503) — quebraria a criação de TODO card.
-- Em AFTER o evento vê a linha já gravada.
--
-- O carimbo usa `clock_timestamp()`, não `now()`: `now()` é o horário
-- do INÍCIO da transação, então dois movimentos de etapa na mesma
-- transação (reabrir move a etapa e limpa o arquivo no mesmo UPDATE)
-- sairiam com o mesmo instante e o relatório não teria como ordená-los.
--
-- `archived_at` e `archived_from_stage_id` são escritos por UPDATE
-- explícito (varredura/manual). O trigger só registra o que mudou;
-- não corrige nem inventa valores.

CREATE OR REPLACE FUNCTION public.adapto_track_deal_stage_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_kind TEXT;
  v_from UUID;
  v_to UUID;
  v_metadata JSONB;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Todo negócio nasce entrando numa etapa, mesmo que já venha
    -- marcado como ganho/perdido. Um segundo evento `closed` no mesmo
    -- instante preserva o desfecho para o relatório.
    INSERT INTO public.adapto_deal_stage_events (
      account_id, deal_id, pipeline_id, from_stage_id, to_stage_id,
      event_kind, actor_user_id, entered_at, metadata
    ) VALUES (
      NEW.account_id, NEW.id, NEW.pipeline_id, NULL, NEW.stage_id,
      'created', auth.uid(), clock_timestamp(),
      jsonb_build_object('status', NEW.status, 'title', NEW.title)
    );

    IF NEW.status IN ('won', 'lost') THEN
      INSERT INTO public.adapto_deal_stage_events (
        account_id, deal_id, pipeline_id, from_stage_id, to_stage_id,
        event_kind, actor_user_id, entered_at, metadata
      ) VALUES (
        NEW.account_id, NEW.id, NEW.pipeline_id, NEW.stage_id, NULL,
        'closed', auth.uid(), clock_timestamp(),
        jsonb_build_object('from', NEW.status, 'to', NEW.status)
      );
    END IF;

    RETURN NEW;
  END IF;

  -- UPDATE. A ORDEM dos testes importa: reabrir um negócio muda
  -- `archived_at` E `stage_id` no mesmo UPDATE (ver
  -- `adapto_reopen_deal`); se `stage_id` fosse testado primeiro, o
  -- evento sairia como 'moved' e o relatório perderia a reabertura.
  IF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL THEN
    v_kind := 'archived';
    v_from := COALESCE(NEW.archived_from_stage_id, OLD.stage_id);
    v_to := NULL;
    v_metadata := jsonb_build_object('stage', v_from, 'status', NEW.status);

  ELSIF OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL THEN
    v_kind := 'reopened';
    v_from := NULL;
    v_to := NEW.stage_id;
    v_metadata := jsonb_build_object('stage', NEW.stage_id, 'status', NEW.status);

  ELSIF NEW.stage_id IS DISTINCT FROM OLD.stage_id THEN
    v_kind := 'moved';
    v_from := OLD.stage_id;
    v_to := NEW.stage_id;
    v_metadata := jsonb_build_object(
      'from', OLD.stage_id,
      'to', NEW.stage_id,
      'status', NEW.status
    );

  ELSIF NEW.status IS DISTINCT FROM OLD.status
    AND NEW.status IN ('won', 'lost') THEN
    v_kind := 'closed';
    v_from := NEW.stage_id;
    v_to := NULL;
    v_metadata := jsonb_build_object('from', OLD.status, 'to', NEW.status);

  ELSIF NEW.status IS DISTINCT FROM OLD.status
    AND OLD.status IN ('won', 'lost')
    AND NEW.status = 'open' THEN
    -- Reabrir um ganho/perdido devolve o card ao quadro: para o
    -- relatório é o mesmo que sair do arquivo.
    v_kind := 'reopened';
    v_from := NULL;
    v_to := NEW.stage_id;
    v_metadata := jsonb_build_object(
      'from', OLD.status,
      'stage', NEW.stage_id,
      'status', NEW.status
    );

  ELSE
    -- Edição comum (título, valor, responsável, notas): nada que o
    -- relatório precise registrar. Não grava linha.
    RETURN NEW;
  END IF;

  INSERT INTO public.adapto_deal_stage_events (
    account_id, deal_id, pipeline_id, from_stage_id, to_stage_id,
    event_kind, actor_user_id, entered_at, metadata
  ) VALUES (
    NEW.account_id, NEW.id, NEW.pipeline_id, v_from, v_to,
    v_kind, auth.uid(), clock_timestamp(), v_metadata
  );

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.adapto_track_deal_stage_changes() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.adapto_track_deal_stage_changes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS adapto_deal_stage_changes ON public.deals;
CREATE TRIGGER adapto_deal_stage_changes
  AFTER INSERT OR UPDATE OF stage_id, archived_at, status ON public.deals
  FOR EACH ROW EXECUTE FUNCTION public.adapto_track_deal_stage_changes();

-- ============================================================
-- 5. BACKFILL: O HISTÓRICO DOS CARDS QUE JÁ EXISTEM
-- ============================================================
--
-- Sem isso, todo card anterior a esta migration apareceria no
-- relatório como "sem histórico" e o tempo por etapa começaria a
-- contar só a partir de hoje. O backfill é conservador:
--   * um evento 'created' em `deals.created_at`, com a etapa atual
--     como destino (não sabemos a etapa de origem real; a atual é
--     a única informação verdadeira que existe hoje);
--   * um evento 'closed' em `closed_at` para cards won/lost;
--   * um evento 'archived' em `archived_at` para cards arquivados
--     manualmente antes desta migration (hoje não há nenhum, mas a
--     coluna pode ter sido preenchida por um deploy anterior).
--
-- NÃO inventa etapas intermediárias: seria ficção auditável como
-- dado real. O tempo na etapa atual desses cards começa na criação.

-- a) Entrada no pipeline — um por card, idempotente pelo `NOT EXISTS`.
INSERT INTO public.adapto_deal_stage_events (
  account_id, deal_id, pipeline_id, from_stage_id, to_stage_id,
  event_kind, entered_at, metadata
)
SELECT
  d.account_id,
  d.id,
  d.pipeline_id,
  NULL,
  d.stage_id,
  'created',
  COALESCE(d.created_at, now()),
  jsonb_build_object('backfill', true, 'status', d.status)
FROM public.deals d
WHERE NOT EXISTS (
  SELECT 1 FROM public.adapto_deal_stage_events e WHERE e.deal_id = d.id
);

-- b) Fechamento (won/lost). A guarda compara `closed_at` para não
-- duplicar o evento que o trigger já tenha gravado para um card
-- criado depois desta migration.
INSERT INTO public.adapto_deal_stage_events (
  account_id, deal_id, pipeline_id, from_stage_id, to_stage_id,
  event_kind, entered_at, metadata
)
SELECT
  d.account_id,
  d.id,
  d.pipeline_id,
  d.stage_id,
  NULL,
  'closed',
  d.closed_at,
  jsonb_build_object('backfill', true, 'status', d.status)
FROM public.deals d
WHERE d.status IN ('won', 'lost')
  AND d.closed_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public.adapto_deal_stage_events e
    WHERE e.deal_id = d.id
      AND e.event_kind = 'closed'
  );

-- c) Arquivamento pré-existente.
INSERT INTO public.adapto_deal_stage_events (
  account_id, deal_id, pipeline_id, from_stage_id, to_stage_id,
  event_kind, entered_at, metadata
)
SELECT
  d.account_id,
  d.id,
  d.pipeline_id,
  COALESCE(d.archived_from_stage_id, d.stage_id),
  NULL,
  'archived',
  d.archived_at,
  jsonb_build_object('backfill', true, 'status', d.status)
FROM public.deals d
WHERE d.archived_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public.adapto_deal_stage_events e
    WHERE e.deal_id = d.id
      AND e.event_kind = 'archived'
  );
-- ============================================================
-- 6. PUBLICAÇÃO NO REALTIME
-- ============================================================
-- O relatório aberto recebe evento em tempo real; o Kanban já escuta
-- `deals` (migration 081) e passa a ignorar arquivados no cliente.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'adapto_deal_stage_events'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.adapto_deal_stage_events;
  END IF;
END $$;

-- ============================================================
-- 7. DASHBOARD: IGNORAR ARQUIVADOS
-- ============================================================
--
-- Três predicados contavam cards arquivados:
--   a) `pipeline.stages[].dealCount/totalValue` — somava o arquivado
--      na coluna do Kanban do Painel;
--   b) `stats[].idleDeals` — contava arquivado como "parado";
--   c) os KPIs `dealsWon*` já filtram por status, mas um arquivado
--      com status 'won' herdado não existe (auto_archive mantém
--      status 'open'), então ficam intocados.
-- A função é reescrita por inteiro copiando a 091 com os filtros
-- `archived_at IS NULL` adicionados apenas onde fazem diferença.

CREATE OR REPLACE FUNCTION public.dashboard_overview(
  p_days INTEGER,
  p_tz TEXT DEFAULT 'UTC'
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $dashboard$
DECLARE
  v_account UUID;
  v_tz TEXT := 'UTC';
  v_now TIMESTAMPTZ := now();
  v_start TIMESTAMPTZ;
  v_prev_start TIMESTAMPTZ;
  v_prev_end TIMESTAMPTZ;
  v_unit TEXT;
  v_step INTERVAL;
  v_target INTEGER;
  v_waiting_only_unread BOOLEAN := FALSE;
  v_enforce_window BOOLEAN := TRUE;
  v_attention JSONB;
  v_replies JSONB;
  v_volume JSONB;
  v_kpis JSONB;
  v_pipeline JSONB;
  v_campaigns JSONB;
  v_setup JSONB;
BEGIN
  SELECT p.account_id INTO v_account
  FROM profiles p
  WHERE p.user_id = auth.uid();

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'caller is not a member of an account' USING ERRCODE = '42501';
  END IF;

  IF p_days IS NULL OR p_days NOT IN (1, 7, 30, 90) THEN
    RAISE EXCEPTION 'p_days must be one of 1, 7, 30, 90' USING ERRCODE = '22023';
  END IF;

  IF p_tz IS NOT NULL THEN
    BEGIN
      PERFORM v_now AT TIME ZONE p_tz;
      v_tz := p_tz;
    EXCEPTION WHEN invalid_parameter_value THEN
      v_tz := 'UTC';
    END;
  END IF;

  v_start := (date_trunc('day', v_now AT TIME ZONE v_tz) - make_interval(days => p_days - 1)) AT TIME ZONE v_tz;
  v_prev_start := v_start - make_interval(days => p_days);
  v_prev_end := v_now - make_interval(days => p_days);
  v_unit := CASE WHEN p_days = 1 THEN 'hour' ELSE 'day' END;
  v_step := CASE WHEN p_days = 1 THEN interval '1 hour' ELSE interval '1 day' END;

  SELECT
    COALESCE(a.reply_target_minutes, 5),
    COALESCE(a.waiting_only_unread, FALSE),
    COALESCE(a.enforce_messaging_window, TRUE)
  INTO v_target, v_waiting_only_unread, v_enforce_window
  FROM accounts a
  WHERE a.id = v_account;

  v_target := COALESCE(v_target, 5);
  v_waiting_only_unread := COALESCE(v_waiting_only_unread, FALSE);
  v_enforce_window := COALESCE(v_enforce_window, TRUE);

  WITH awaiting_unanswered AS (
    SELECT
      c.id,
      c.contact_id,
      c.assigned_agent_id,
      c.last_message_text,
      c.last_inbound_at,
      (c.ai_autoreply_disabled AND c.ai_handoff_summary IS NOT NULL) AS handed_off,
      COALESCE((
        SELECT min(m.created_at)
        FROM messages m
        WHERE m.conversation_id = c.id
          AND m.sender_type = 'customer'
          AND m.created_at > COALESCE(
            CASE
              WHEN c.ai_autoreply_disabled AND c.ai_handoff_summary IS NOT NULL THEN (
                SELECT max(hm.created_at)
                FROM messages hm
                WHERE hm.conversation_id = c.id
                  AND hm.sender_type = 'agent'
                  AND hm.status <> 'failed'
              )
              ELSE c.last_reply_at
            END,
            '-infinity'::timestamptz
          )
      ), c.last_inbound_at) AS waiting_since
    FROM conversations c
    WHERE c.account_id = v_account
      AND c.status <> 'closed'
      AND COALESCE(c.kind, 'direct') <> 'group'
      AND c.last_inbound_at IS NOT NULL
      AND (
        (c.last_reply_at IS NULL OR c.last_reply_at < c.last_inbound_at)
        OR (
          c.ai_autoreply_disabled = TRUE
          AND c.ai_handoff_summary IS NOT NULL
          AND NOT EXISTS (
            SELECT 1
            FROM messages hm
            WHERE hm.conversation_id = c.id
              AND hm.sender_type = 'agent'
              AND hm.status <> 'failed'
              AND hm.created_at >= c.last_inbound_at
          )
        )
      )
  ),
  awaiting AS (
    SELECT
      c.id,
      c.contact_id,
      c.assigned_agent_id,
      c.last_message_text,
      c.last_inbound_at,
      (c.ai_autoreply_disabled AND c.ai_handoff_summary IS NOT NULL) AS handed_off,
      COALESCE((
        SELECT min(u.created_at)
        FROM (
          SELECT m.created_at
          FROM messages m
          WHERE m.conversation_id = c.id
            AND m.sender_type = 'customer'
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT GREATEST(c.unread_count, 1)
        ) u
      ), c.last_inbound_at) AS waiting_since
    FROM conversations c
    WHERE v_waiting_only_unread
      AND c.account_id = v_account
      AND c.status <> 'closed'
      AND COALESCE(c.kind, 'direct') <> 'group'
      AND c.last_inbound_at IS NOT NULL
      AND c.unread_count > 0
    UNION ALL
    SELECT
      au.id,
      au.contact_id,
      au.assigned_agent_id,
      au.last_message_text,
      au.last_inbound_at,
      au.handed_off,
      au.waiting_since
    FROM awaiting_unanswered au
    WHERE NOT v_waiting_only_unread
  ),
  failed AS (
    SELECT m.id, m.conversation_id, m.content_text, m.error_code, m.error_title, m.created_at,
           ct.name AS contact_name, ct.phone AS contact_phone
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    LEFT JOIN contacts ct ON ct.id = c.contact_id
    WHERE c.account_id = v_account
      AND m.sender_type <> 'customer'
      AND m.status = 'failed'
      AND m.created_at >= v_now - interval '24 hours'
  )
  SELECT jsonb_build_object(
    'waiting', (SELECT count(*) FROM awaiting),
    'waitingUnanswered', (SELECT count(*) FROM awaiting_unanswered),
    'oldestWaitingSince', (SELECT min(waiting_since) FROM awaiting),
    'waitingOverTarget', (SELECT count(*) FROM awaiting WHERE waiting_since < v_now - make_interval(mins => v_target)),
    'unassigned', (
      SELECT count(*) FROM conversations c
      WHERE c.account_id = v_account AND c.status = 'open' AND c.assigned_agent_id IS NULL
    ),
    'windowsClosing', CASE
      WHEN v_enforce_window THEN (
        SELECT count(*) FROM awaiting
        WHERE last_inbound_at > v_now - interval '24 hours'
          AND last_inbound_at <= v_now - interval '22 hours'
      )
      ELSE 0
    END,
    'failed', (SELECT count(*) FROM failed),
    'failedMessages', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', f.id,
        'conversationId', f.conversation_id,
        'contactName', f.contact_name,
        'contactPhone', f.contact_phone,
        'preview', left(f.content_text, 120),
        'errorCode', f.error_code,
        'errorTitle', f.error_title,
        'at', f.created_at
      ) ORDER BY f.created_at DESC)
      FROM (SELECT * FROM failed ORDER BY created_at DESC LIMIT 10) f
    ), '[]'::jsonb),
    'queue', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'conversationId', q.id,
        'contactName', ct.name,
        'contactPhone', ct.phone,
        'avatarUrl', ct.avatar_url,
        'preview', left(q.last_message_text, 120),
        'waitingSince', q.waiting_since,
        'windowClosesAt', q.last_inbound_at + interval '24 hours',
        'assignedAgentId', q.assigned_agent_id,
        'handedOff', COALESCE(q.handed_off, false)
      ) ORDER BY q.waiting_since)
      FROM (SELECT * FROM awaiting ORDER BY waiting_since LIMIT 6) q
      LEFT JOIN contacts ct ON ct.id = q.contact_id
    ), '[]'::jsonb),
    'queueUnanswered', CASE
      WHEN v_waiting_only_unread THEN COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'conversationId', q.id,
          'contactName', ct.name,
          'contactPhone', ct.phone,
          'avatarUrl', ct.avatar_url,
          'preview', left(q.last_message_text, 120),
          'waitingSince', q.waiting_since,
          'windowClosesAt', q.last_inbound_at + interval '24 hours',
          'assignedAgentId', q.assigned_agent_id,
          'handedOff', COALESCE(q.handed_off, false)
        ) ORDER BY q.waiting_since)
        FROM (SELECT * FROM awaiting_unanswered ORDER BY waiting_since LIMIT 6) q
        LEFT JOIN contacts ct ON ct.id = q.contact_id
      ), '[]'::jsonb)
      ELSE NULL
    END
  ) INTO v_attention;

  WITH msgs AS (
    SELECT m.id, m.conversation_id, m.sender_type, m.ai_generated, m.status, m.created_at
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    WHERE c.account_id = v_account
      AND m.created_at >= v_prev_start - interval '1 day'
  ),
  streams AS (
    SELECT
      'human'::text AS kind,
      conversation_id,
      created_at,
      sender_type = 'customer' AS is_customer,
      lag(sender_type = 'customer') OVER (PARTITION BY conversation_id ORDER BY created_at, id) AS prev_customer
    FROM msgs
    WHERE sender_type = 'customer' OR (sender_type = 'agent' AND status <> 'failed')
    UNION ALL
    SELECT
      'ai'::text,
      conversation_id,
      created_at,
      sender_type = 'customer',
      lag(sender_type = 'customer') OVER (PARTITION BY conversation_id ORDER BY created_at, id)
    FROM msgs
    WHERE sender_type = 'customer' OR (ai_generated AND status <> 'failed')
  ),
  turns AS (
    SELECT
      s.kind,
      s.created_at AS asked_at,
      r.sender_id AS reply_agent,
      extract(epoch FROM r.created_at - s.created_at) / 60.0 AS minutes
    FROM streams s
    CROSS JOIN LATERAL (
      SELECT m2.sender_id, m2.created_at
      FROM messages m2
      WHERE m2.conversation_id = s.conversation_id
        AND m2.created_at > s.created_at
        AND m2.status <> 'failed'
        AND CASE WHEN s.kind = 'human' THEN m2.sender_type = 'agent' ELSE m2.ai_generated END
      ORDER BY m2.created_at, m2.id
      LIMIT 1
    ) r
    WHERE s.is_customer
      AND s.prev_customer IS NOT TRUE
      AND s.created_at >= v_prev_start
  ),
  members AS (
    SELECT p.user_id, p.full_name, p.avatar_url, p.account_role
    FROM profiles p
    WHERE p.account_id = v_account
  )
  SELECT jsonb_build_object(
    'medianHuman', (
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes)
      FROM turns WHERE kind = 'human' AND asked_at >= v_start
    ),
    'medianHumanPrevious', (
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes)
      FROM turns WHERE kind = 'human' AND asked_at >= v_prev_start AND asked_at < v_prev_end
    ),
    'team', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'userId', mb.user_id,
        'name', mb.full_name,
        'avatarUrl', mb.avatar_url,
        'role', mb.account_role,
        'presence', mp.status,
        'lastSeenAt', mp.last_seen_at,
        'open', (
          SELECT count(*) FROM conversations c
          WHERE c.account_id = v_account AND c.status <> 'closed' AND c.assigned_agent_id = mb.user_id
        ),
        'replies', (
          SELECT count(*) FROM turns
          WHERE kind = 'human' AND reply_agent = mb.user_id AND asked_at >= v_start
        ),
        'medianMinutes', (
          SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes)
          FROM turns
          WHERE kind = 'human' AND reply_agent = mb.user_id AND asked_at >= v_start
        )
      ) ORDER BY mb.full_name NULLS LAST)
      FROM members mb
      LEFT JOIN member_presence mp ON mp.user_id = mb.user_id AND mp.account_id = v_account
    ), '[]'::jsonb),
    'ai', jsonb_build_object(
      'replies', (
        SELECT count(*)
        FROM messages m
        JOIN conversations c ON c.id = m.conversation_id
        WHERE c.account_id = v_account AND m.ai_generated AND m.created_at >= v_start
      ),
      'medianMinutes', (
        SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes)
        FROM turns WHERE kind = 'ai' AND asked_at >= v_start
      )
    )
  ) INTO v_replies;

  WITH buckets AS (
    SELECT b
    FROM generate_series(
      date_trunc(v_unit, v_start AT TIME ZONE v_tz),
      date_trunc(v_unit, v_now AT TIME ZONE v_tz),
      v_step
    ) AS b
  ),
  period_msgs AS (
    SELECT m.sender_type, m.created_at AT TIME ZONE v_tz AS local_at
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    WHERE c.account_id = v_account
      AND m.created_at >= v_start
  ),
  msg_counts AS (
    SELECT date_trunc(v_unit, local_at) AS b,
           count(*) FILTER (WHERE sender_type = 'customer') AS incoming,
           count(*) FILTER (WHERE sender_type <> 'customer') AS outgoing
    FROM period_msgs
    GROUP BY 1
  ),
  conv_counts AS (
    SELECT date_trunc(v_unit, created_at AT TIME ZONE v_tz) AS b, count(*) AS n
    FROM conversations
    WHERE account_id = v_account AND created_at >= v_start
    GROUP BY 1
  ),
  resolved_counts AS (
    SELECT date_trunc(v_unit, closed_at AT TIME ZONE v_tz) AS b, count(*) AS n
    FROM conversations
    WHERE account_id = v_account AND status = 'closed' AND closed_at >= v_start
    GROUP BY 1
  ),
  won_counts AS (
    SELECT date_trunc(v_unit, closed_at AT TIME ZONE v_tz) AS b, count(*) AS n
    FROM deals
    WHERE account_id = v_account AND status = 'won' AND closed_at >= v_start
    GROUP BY 1
  )
  SELECT jsonb_build_object(
    'series', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        't', to_char(bk.b, 'YYYY-MM-DD"T"HH24:MI'),
        'incoming', COALESCE(mc.incoming, 0),
        'outgoing', COALESCE(mc.outgoing, 0),
        'newConversations', COALESCE(cc.n, 0),
        'resolved', COALESCE(rc.n, 0),
        'dealsWon', COALESCE(wc.n, 0)
      ) ORDER BY bk.b)
      FROM buckets bk
      LEFT JOIN msg_counts mc ON mc.b = bk.b
      LEFT JOIN conv_counts cc ON cc.b = bk.b
      LEFT JOIN resolved_counts rc ON rc.b = bk.b
      LEFT JOIN won_counts wc ON wc.b = bk.b
    ), '[]'::jsonb),
    'hourly', (
      SELECT jsonb_agg(COALESCE(h.n, 0) ORDER BY hr.hour)
      FROM generate_series(0, 23) AS hr(hour)
      LEFT JOIN (
        SELECT extract(hour FROM local_at)::int AS hour, count(*) AS n
        FROM period_msgs
        WHERE sender_type = 'customer'
        GROUP BY 1
      ) h ON h.hour = hr.hour
    )
  ) INTO v_volume;

  SELECT jsonb_build_object(
    'newConversations', (
      SELECT count(*) FROM conversations
      WHERE account_id = v_account AND created_at >= v_start
    ),
    'newConversationsPrevious', (
      SELECT count(*) FROM conversations
      WHERE account_id = v_account AND created_at >= v_prev_start AND created_at < v_prev_end
    ),
    'resolved', (
      SELECT count(*) FROM conversations
      WHERE account_id = v_account AND status = 'closed' AND closed_at >= v_start
    ),
    'resolvedPrevious', (
      SELECT count(*) FROM conversations
      WHERE account_id = v_account AND status = 'closed' AND closed_at >= v_prev_start AND closed_at < v_prev_end
    ),
    'dealsWon', (
      SELECT count(*) FROM deals
      WHERE account_id = v_account AND status = 'won' AND closed_at >= v_start
    ),
    'dealsWonPrevious', (
      SELECT count(*) FROM deals
      WHERE account_id = v_account AND status = 'won' AND closed_at >= v_prev_start AND closed_at < v_prev_end
    ),
    'dealsWonValue', (
      SELECT COALESCE(sum(value), 0) FROM deals
      WHERE account_id = v_account AND status = 'won' AND closed_at >= v_start
    ),
    'broadcastDelivered', (
      SELECT COALESCE(sum(delivered_count), 0) FROM broadcasts
      WHERE account_id = v_account AND status IN ('sending', 'sent')
        AND COALESCE(scheduled_at, created_at) >= v_start
    ),
    'broadcastRead', (
      SELECT COALESCE(sum(read_count), 0) FROM broadcasts
      WHERE account_id = v_account AND status IN ('sending', 'sent')
        AND COALESCE(scheduled_at, created_at) >= v_start
    ),
    'broadcastDeliveredPrevious', (
      SELECT COALESCE(sum(delivered_count), 0) FROM broadcasts
      WHERE account_id = v_account AND status IN ('sending', 'sent')
        AND COALESCE(scheduled_at, created_at) >= v_prev_start
        AND COALESCE(scheduled_at, created_at) < v_prev_end
    ),
    'broadcastReadPrevious', (
      SELECT COALESCE(sum(read_count), 0) FROM broadcasts
      WHERE account_id = v_account AND status IN ('sending', 'sent')
        AND COALESCE(scheduled_at, created_at) >= v_prev_start
        AND COALESCE(scheduled_at, created_at) < v_prev_end
    )
  ) INTO v_kpis;

  SELECT jsonb_build_object(
    'pipelines', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', pl.id, 'name', pl.name) ORDER BY pl.created_at, pl.id)
      FROM pipelines pl
      WHERE pl.account_id = v_account
    ), '[]'::jsonb),
    'stages', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', s.id,
        'pipelineId', s.pipeline_id,
        'name', s.name,
        'color', s.color,
        'dealCount', (SELECT count(*) FROM deals d WHERE d.stage_id = s.id AND d.status = 'open' AND d.archived_at IS NULL),
        'totalValue', (SELECT COALESCE(sum(d.value), 0) FROM deals d WHERE d.stage_id = s.id AND d.status = 'open' AND d.archived_at IS NULL)
      ) ORDER BY s.position, s.created_at)
      FROM pipeline_stages s
      JOIN pipelines pl ON pl.id = s.pipeline_id
      WHERE pl.account_id = v_account
    ), '[]'::jsonb),
    'stats', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'pipelineId', pl.id,
        'won', (
          SELECT count(*) FROM deals d
          WHERE d.pipeline_id = pl.id AND d.status = 'won' AND d.closed_at >= v_start
        ),
        'lost', (
          SELECT count(*) FROM deals d
          WHERE d.pipeline_id = pl.id AND d.status = 'lost' AND d.closed_at >= v_start
        ),
        'avgDaysToWin', (
          SELECT avg(extract(epoch FROM d.closed_at - d.created_at) / 86400.0) FROM deals d
          WHERE d.pipeline_id = pl.id AND d.status = 'won' AND d.closed_at >= v_start
        ),
        'idleDeals', (
          SELECT count(*) FROM deals d
          WHERE d.pipeline_id = pl.id AND d.status = 'open' AND d.archived_at IS NULL AND d.updated_at < v_now - interval '7 days'
        )
      ))
      FROM pipelines pl
      WHERE pl.account_id = v_account
    ), '[]'::jsonb)
  ) INTO v_pipeline;

  SELECT jsonb_build_object(
    'latestBroadcast', (
      SELECT jsonb_build_object(
        'id', b.id,
        'name', b.name,
        'status', b.status,
        'at', COALESCE(b.scheduled_at, b.created_at),
        'recipients', b.total_recipients,
        'delivered', b.delivered_count,
        'read', b.read_count,
        'replied', b.replied_count,
        'failed', b.failed_count
      )
      FROM broadcasts b
      WHERE b.account_id = v_account AND b.status IN ('sending', 'sent', 'failed')
      ORDER BY COALESCE(b.scheduled_at, b.created_at) DESC
      LIMIT 1
    ),
    'automationRuns', (
      SELECT count(*) FROM automation_logs
      WHERE account_id = v_account AND created_at >= v_start
    ),
    'automationFailed', (
      SELECT count(*) FROM automation_logs
      WHERE account_id = v_account AND created_at >= v_start AND status = 'failed'
    ),
    'flowFailed', (
      SELECT count(*) FROM flow_runs
      WHERE account_id = v_account AND status = 'failed' AND ended_at >= v_start
    ),
    'topFailingFlow', (
      SELECT jsonb_build_object('id', f.id, 'name', f.name, 'failed', count(*))
      FROM flow_runs r
      JOIN flows f ON f.id = r.flow_id
      WHERE r.account_id = v_account AND r.status = 'failed' AND r.ended_at >= v_start
      GROUP BY f.id, f.name
      ORDER BY count(*) DESC, f.name
      LIMIT 1
    ),
    'templatesApproved', (
      SELECT count(*) FROM message_templates
      WHERE account_id = v_account AND status = 'APPROVED'
    ),
    'templatesRejected', (
      SELECT count(*) FROM message_templates
      WHERE account_id = v_account AND status = 'REJECTED'
    )
  ) INTO v_campaigns;

  SELECT jsonb_build_object(
    'whatsappConnected', EXISTS (
      SELECT 1 FROM whatsapp_config WHERE account_id = v_account AND status = 'connected'
    ),
    'hasContacts', EXISTS (SELECT 1 FROM contacts WHERE account_id = v_account),
    'hasApprovedTemplate', EXISTS (
      SELECT 1 FROM message_templates WHERE account_id = v_account AND status = 'APPROVED'
    ),
    'memberCount', (SELECT count(*) FROM profiles WHERE account_id = v_account),
    'hasConversations', EXISTS (SELECT 1 FROM conversations WHERE account_id = v_account)
  ) INTO v_setup;

  RETURN jsonb_build_object(
    'generatedAt', v_now,
    'timeZone', v_tz,
    'days', p_days,
    'unit', v_unit,
    'periodStart', v_start,
    'previousStart', v_prev_start,
    'previousEnd', v_prev_end,
    'replyTargetMinutes', v_target,
    'enforceMessagingWindow', v_enforce_window,
    'waitingOnlyUnread', v_waiting_only_unread,
    'attention', v_attention,
    'replies', v_replies,
    'volume', v_volume,
    'kpis', v_kpis,
    'pipeline', v_pipeline,
    'campaigns', v_campaigns,
    'setup', v_setup
  );
END;
$dashboard$;

ALTER FUNCTION public.dashboard_overview(INTEGER, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.dashboard_overview(INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dashboard_overview(INTEGER, TEXT) TO authenticated;


-- ============================================================
-- 8. RELATÓRIO DO PIPELINE (RPC)
-- ============================================================
--
-- Uma única chamada devolve tudo o que a tela desenha:
--   * `period`  — janela efetiva e fuso usados;
--   * `summary` — entradas, saídas, atendidos, ganhos, perdidos e
--                 tempo médio até o atendimento;
--   * `stages`  — por etapa: entraram, saíram, em andamento agora,
--                 tempo médio e mediana;
--   * `agents`  — ranking por responsável;
--   * `outcomes`— ganho/perdido/arquivado e valor;
--   * `leads`   — lista detalhada, com a etapa atual e o tempo nela.
--
-- Arquivado NÃO é filtrado: a linha do tempo de um atendido precisa
-- continuar disponível depois que ele sai do quadro. O filtro por
-- situação é feito na tela (abas "No quadro" / "Atendidos" / "Todos").

CREATE OR REPLACE FUNCTION public.adapto_pipeline_report(
  p_pipeline_id UUID,
  p_from TIMESTAMPTZ,
  p_to TIMESTAMPTZ,
  p_tz TEXT DEFAULT 'UTC'
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $report$
DECLARE
  v_account UUID;
  v_tz TEXT := 'UTC';
  v_pipeline UUID;
  v_result JSONB;
BEGIN
  SELECT p.account_id INTO v_account
  FROM profiles p
  WHERE p.user_id = auth.uid();

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'caller is not a member of an account' USING ERRCODE = '42501';
  END IF;

  IF p_from IS NULL OR p_to IS NULL OR p_from >= p_to THEN
    RAISE EXCEPTION 'invalid period' USING ERRCODE = '22023';
  END IF;

  IF p_tz IS NOT NULL THEN
    BEGIN
      PERFORM now() AT TIME ZONE p_tz;
      v_tz := p_tz;
    EXCEPTION WHEN invalid_parameter_value THEN
      v_tz := 'UTC';
    END;
  END IF;

  -- O pipeline precisa pertencer à conta do chamador. NULL = todos os
  -- pipelines da conta.
  IF p_pipeline_id IS NOT NULL THEN
    SELECT pl.id INTO v_pipeline
    FROM pipelines pl
    WHERE pl.id = p_pipeline_id AND pl.account_id = v_account;

    IF v_pipeline IS NULL THEN
      RAISE EXCEPTION 'pipeline not found' USING ERRCODE = '42501';
    END IF;
  END IF;

  WITH
  -- Todos os cards do escopo. Arquivado continua dentro de propósito:
  -- "os registros ficam no relatório" é o pedido central da feature.
  scoped AS (
    SELECT d.*
    FROM deals d
    JOIN pipelines pl ON pl.id = d.pipeline_id
    WHERE pl.account_id = v_account
      AND (v_pipeline IS NULL OR d.pipeline_id = v_pipeline)
  ),
  -- Entrada do card no pipeline. Base única de todo "tempo desde que
  -- chegou": o relatório nunca mistura `deals.created_at` com o log.
  pipeline_entry AS (
    SELECT
      s.id AS deal_id,
      COALESCE(
        (SELECT min(e.entered_at) FROM adapto_deal_stage_events e WHERE e.deal_id = s.id),
        s.created_at
      ) AS at
    FROM scoped s
  ),
  -- Eventos no período (contadores de fluxo).
  events AS (
    SELECT e.*
    FROM adapto_deal_stage_events e
    JOIN scoped s ON s.id = e.deal_id
    WHERE e.entered_at >= p_from AND e.entered_at < p_to
  ),
  -- Cards tocados no período (qualquer evento dentro da janela).
  touched AS (
    SELECT DISTINCT deal_id FROM events
  ),
  entries AS (
    SELECT ev.to_stage_id AS stage_id, count(*) AS n
    FROM events ev
    WHERE ev.to_stage_id IS NOT NULL
      AND ev.event_kind IN ('created', 'moved', 'reopened')
    GROUP BY 1
  ),
  exits AS (
    SELECT ev.from_stage_id AS stage_id, count(*) AS n
    FROM events ev
    WHERE ev.from_stage_id IS NOT NULL
      AND ev.event_kind IN ('moved', 'archived', 'closed')
    GROUP BY 1
  ),
  -- Toda entrada em etapa, de qualquer data — a saída pode cair dentro
  -- do período mesmo que a entrada tenha sido antes dele.
  entry_points AS (
    SELECT ev.deal_id, ev.to_stage_id AS stage_id, ev.entered_at
    FROM adapto_deal_stage_events ev
    JOIN scoped s ON s.id = ev.deal_id
    WHERE ev.to_stage_id IS NOT NULL
      AND ev.event_kind IN ('created', 'moved', 'reopened')
  ),
  residence AS (
    SELECT
      ep.stage_id,
      ep.deal_id,
      ep.entered_at,
      nxt.entered_at AS left_at
    FROM entry_points ep
    LEFT JOIN LATERAL (
      SELECT e2.entered_at
      FROM adapto_deal_stage_events e2
      WHERE e2.deal_id = ep.deal_id
        AND e2.entered_at > ep.entered_at
      ORDER BY e2.entered_at ASC
      LIMIT 1
    ) nxt ON TRUE
  ),
  -- Amostra do tempo médio: permanências que TERMINARAM no período.
  -- Usar todos os cards que passaram pela etapa puniria uma etapa só
  -- porque ela acumula quem chegou hoje; usar só entradas no período
  -- contaria de menos o card que entrou antes e saiu agora. "Saiu no
  -- período" casa com `exited`.
  durations AS (
    SELECT
      r.stage_id,
      (r.left_at - r.entered_at) AS duration
    FROM residence r
    WHERE r.left_at IS NOT NULL
      AND r.left_at >= p_from AND r.left_at < p_to
  ),
  -- Tempo corrente: há quanto tempo os cards QUE ESTÃO na etapa agora
  -- esperam. É o número operacional ("a fila está parada há quanto?").
  open_residence AS (
    SELECT
      r.stage_id,
      -- GREATEST(0, …): `now()` é o início da transação e o evento é
      -- carimbado com `clock_timestamp()`. Se alguém criar um card e
      -- pedir o relatório na MESMA transação, a diferença seria
      -- negativa por milissegundos. Um tempo negativo não existe.
      GREATEST(interval '0', now() - r.entered_at) AS duration
    FROM residence r
    JOIN scoped s ON s.id = r.deal_id
    WHERE r.left_at IS NULL
      AND s.stage_id = r.stage_id
      AND s.archived_at IS NULL
      AND s.status = 'open'
  ),
  attended AS (
    SELECT s.* FROM scoped s
    WHERE s.archived_at >= p_from AND s.archived_at < p_to
  ),
  won_period AS (
    SELECT s.* FROM scoped s
    WHERE s.status = 'won' AND s.closed_at >= p_from AND s.closed_at < p_to
  ),
  lost_period AS (
    SELECT s.* FROM scoped s
    WHERE s.status = 'lost' AND s.closed_at >= p_from AND s.closed_at < p_to
  ),
  agent_stats AS (
    SELECT
      s.assigned_to,
      count(*) AS deals,
      count(*) FILTER (WHERE s.archived_at IS NOT NULL) AS attended,
      count(*) FILTER (WHERE s.status = 'won') AS won,
      avg(EXTRACT(EPOCH FROM (COALESCE(s.closed_at, s.archived_at) - pe.at)))
        FILTER (WHERE s.closed_at IS NOT NULL OR s.archived_at IS NOT NULL) AS avg_seconds
    FROM scoped s
    JOIN pipeline_entry pe ON pe.deal_id = s.id
    WHERE s.id IN (SELECT deal_id FROM touched)
       OR (s.archived_at IS NULL AND s.status = 'open')
    GROUP BY s.assigned_to
  )
  SELECT jsonb_build_object(
    'period', jsonb_build_object(
      'from', p_from,
      'to', p_to,
      'tz', v_tz
    ),
    'summary', jsonb_build_object(
      'entered', (SELECT COALESCE(sum(n), 0) FROM entries),
      'exited', (SELECT COALESCE(sum(n), 0) FROM exits),
      -- Estado de AGORA do quadro: é isso que o operador vê no Kanban.
      'inProgress', (SELECT count(*) FROM scoped WHERE archived_at IS NULL AND status = 'open'),
      -- Saídas do período, por motivo.
      'attended', (SELECT count(*) FROM attended),
      'won', (SELECT count(*) FROM won_period),
      'lost', (SELECT count(*) FROM lost_period),
      'wonValue', (SELECT COALESCE(sum(value), 0) FROM won_period),
      -- Tempo do lead desde a chegada no pipeline até ser atendido:
      -- a pergunta "quanto tempo esse lead levou para ser atendido".
      'avgSecondsToAttend', (
        SELECT avg(EXTRACT(EPOCH FROM (a.archived_at - pe.at)))
        FROM attended a
        JOIN pipeline_entry pe ON pe.deal_id = a.id
      ),
      'archiveStageId', (
        SELECT pl.auto_archive_stage_id
        FROM pipelines pl
        WHERE pl.account_id = v_account
          AND (v_pipeline IS NULL OR pl.id = v_pipeline)
          AND pl.auto_archive_after_hours IS NOT NULL
        LIMIT 1
      )
    ),
    'stages', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', st.id,
        'name', st.name,
        'color', st.color,
        'position', st.position,
        'entered', COALESCE(en.n, 0),
        'exited', COALESCE(ex.n, 0),
        'inProgress', (
          SELECT count(*) FROM scoped s
          WHERE s.stage_id = st.id AND s.archived_at IS NULL AND s.status = 'open'
        ),
        'avgSeconds', (
          SELECT avg(EXTRACT(EPOCH FROM du.duration))
          FROM durations du WHERE du.stage_id = st.id
        ),
        'medianSeconds', (
          SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM du.duration))
          FROM durations du WHERE du.stage_id = st.id
        ),
        'sampleSize', (SELECT count(*) FROM durations du WHERE du.stage_id = st.id),
        'openAvgSeconds', (
          SELECT avg(EXTRACT(EPOCH FROM ores.duration))
          FROM open_residence ores WHERE ores.stage_id = st.id
        ),
        'oldestOpenSeconds', (
          SELECT max(EXTRACT(EPOCH FROM ores.duration))
          FROM open_residence ores WHERE ores.stage_id = st.id
        )
      ) ORDER BY st.position, st.created_at)
      FROM pipeline_stages st
      JOIN pipelines pl ON pl.id = st.pipeline_id
      LEFT JOIN entries en ON en.stage_id = st.id
      LEFT JOIN exits ex ON ex.stage_id = st.id
      WHERE pl.account_id = v_account
        AND (v_pipeline IS NULL OR st.pipeline_id = v_pipeline)
    ), '[]'::jsonb),
    'agents', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', ag.assigned_to,
        'name', COALESCE(pr.full_name, 'Sem responsável'),
        'deals', ag.deals,
        'attended', ag.attended,
        'won', ag.won,
        'avgSeconds', ag.avg_seconds
      ) ORDER BY ag.deals DESC, ag.attended DESC)
      FROM agent_stats ag
      LEFT JOIN profiles pr ON pr.id = ag.assigned_to
      WHERE ag.assigned_to IS NOT NULL
    ), '[]'::jsonb),
    'outcomes', jsonb_build_object(
      'won', (SELECT count(*) FROM won_period),
      'lost', (SELECT count(*) FROM lost_period),
      'archived', (SELECT count(*) FROM attended),
      'open', (SELECT count(*) FROM scoped WHERE archived_at IS NULL AND status = 'open'),
      'wonValue', (SELECT COALESCE(sum(value), 0) FROM won_period),
      'lostValue', (SELECT COALESCE(sum(value), 0) FROM lost_period)
    ),
    -- Lista detalhada. Inclui o que está no quadro agora MAIS tudo que
    -- teve evento no período — inclusive arquivado, que é justamente o
    -- registro que precisa sobreviver à limpeza diária.
    'leads', COALESCE((
      SELECT jsonb_agg(row ORDER BY row->>'sortAt' DESC NULLS LAST)
      FROM (
        SELECT jsonb_build_object(
          'sortAt', COALESCE(s.archived_at, s.closed_at, s.updated_at, s.created_at),
          'dealId', s.id,
          'title', s.title,
          'value', s.value,
          'currency', s.currency,
          'status', s.status,
          'archivedAt', s.archived_at,
          'closedAt', s.closed_at,
          'pipelineId', s.pipeline_id,
          'stageId', s.stage_id,
          'stageName', st.name,
          'stageColor', st.color,
          'contactId', s.contact_id,
          'contactName', ct.name,
          'contactPhone', ct.phone,
          'assignedTo', s.assigned_to,
          'assigneeName', pr.full_name,
          'conversationId', s.conversation_id,
          'pipelineEnteredAt', pe.at,
          -- Quando entrou na etapa ATUAL (último evento que a alcançou).
          'stageEnteredAt', COALESCE(
            (
              SELECT max(e.entered_at)
              FROM adapto_deal_stage_events e
              WHERE e.deal_id = s.id
                AND e.to_stage_id = s.stage_id
                AND e.event_kind IN ('created', 'moved', 'reopened')
            ),
            pe.at
          ),
          -- Tempo na etapa atual: congelado quando o card saiu do
          -- quadro; correndo para quem está no quadro agora.
          'secondsInStage', GREATEST(0, EXTRACT(EPOCH FROM (
            COALESCE(s.archived_at, s.closed_at, now())
            - COALESCE(
                (
                  SELECT max(e.entered_at)
                  FROM adapto_deal_stage_events e
                  WHERE e.deal_id = s.id
                    AND e.to_stage_id = s.stage_id
                    AND e.event_kind IN ('created', 'moved', 'reopened')
                ),
                pe.at
              )
          ))),
          'secondsInPipeline', GREATEST(0, EXTRACT(EPOCH FROM (
            COALESCE(s.archived_at, s.closed_at, now()) - pe.at
          )))
        ) AS row
        FROM scoped s
        JOIN pipeline_entry pe ON pe.deal_id = s.id
        LEFT JOIN pipeline_stages st ON st.id = s.stage_id
        LEFT JOIN contacts ct ON ct.id = s.contact_id
        LEFT JOIN profiles pr ON pr.id = s.assigned_to
        WHERE s.id IN (SELECT deal_id FROM touched)
           OR (s.archived_at IS NULL AND s.status = 'open')
      ) rows
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$report$;

ALTER FUNCTION public.adapto_pipeline_report(UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.adapto_pipeline_report(UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adapto_pipeline_report(UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT)
  TO authenticated;

-- ============================================================
-- 9. ARQUIVAMENTO / REABERTURA (RPC)
-- ============================================================
--
-- Arquivar manualmente (botão no card) e reabrir (no relatório).
-- Ambas validam a conta do chamador e propagam o evento pelo trigger
-- acima. `p_stage_id` em `adapto_reopen_deal` permite escolher a
-- etapa de retorno; omitido, usa `archived_from_stage_id`.

CREATE OR REPLACE FUNCTION public.adapto_archive_deal(p_deal_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_deal deals%ROWTYPE;
BEGIN
  SELECT p.account_id INTO v_account
  FROM profiles p
  WHERE p.user_id = auth.uid();

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'caller is not a member of an account' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_deal FROM deals d WHERE d.id = p_deal_id;

  IF NOT FOUND OR v_deal.account_id <> v_account THEN
    RAISE EXCEPTION 'deal not found' USING ERRCODE = '42501';
  END IF;

  IF v_deal.archived_at IS NOT NULL THEN
    RETURN FALSE;
  END IF;

  UPDATE deals
  SET archived_at = now(),
      archived_from_stage_id = v_deal.stage_id,
      updated_at = now()
  WHERE id = p_deal_id;

  RETURN TRUE;
END;
$$;

ALTER FUNCTION public.adapto_archive_deal(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.adapto_archive_deal(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adapto_archive_deal(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.adapto_reopen_deal(
  p_deal_id UUID,
  p_stage_id UUID DEFAULT NULL
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_deal deals%ROWTYPE;
  v_target_stage UUID;
  v_first_stage UUID;
BEGIN
  SELECT p.account_id INTO v_account
  FROM profiles p
  WHERE p.user_id = auth.uid();

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'caller is not a member of an account' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_deal FROM deals d WHERE d.id = p_deal_id;

  IF NOT FOUND OR v_deal.account_id <> v_account THEN
    RAISE EXCEPTION 'deal not found' USING ERRCODE = '42501';
  END IF;

  IF v_deal.archived_at IS NULL AND v_deal.status = 'open' THEN
    RETURN FALSE;
  END IF;

  -- Etapa explícita > etapa de arquivamento (se ainda existir) >
  -- primeira etapa do pipeline.
  IF p_stage_id IS NOT NULL THEN
    SELECT s.id INTO v_target_stage
    FROM pipeline_stages s
    WHERE s.id = p_stage_id AND s.pipeline_id = v_deal.pipeline_id;
  END IF;

  IF v_target_stage IS NULL AND v_deal.archived_from_stage_id IS NOT NULL THEN
    SELECT s.id INTO v_target_stage
    FROM pipeline_stages s
    WHERE s.id = v_deal.archived_from_stage_id
      AND s.pipeline_id = v_deal.pipeline_id;
  END IF;

  IF v_target_stage IS NULL THEN
    SELECT s.id INTO v_first_stage
    FROM pipeline_stages s
    WHERE s.pipeline_id = v_deal.pipeline_id
    ORDER BY s.position, s.created_at
    LIMIT 1;
    v_target_stage := v_first_stage;
  END IF;

  IF v_target_stage IS NULL THEN
    RAISE EXCEPTION 'pipeline has no stages' USING ERRCODE = '22023';
  END IF;

  UPDATE deals
  SET archived_at = NULL,
      archived_from_stage_id = NULL,
      stage_id = v_target_stage,
      status = 'open',
      closed_at = NULL,
      updated_at = now()
  WHERE id = p_deal_id;

  RETURN TRUE;
END;
$$;

ALTER FUNCTION public.adapto_reopen_deal(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.adapto_reopen_deal(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adapto_reopen_deal(UUID, UUID) TO authenticated;

-- ============================================================
-- 10. VARREDURA DIÁRIA (RPC chamada pelo servidor)
-- ============================================================
--
-- O servidor Next (`src/adapto/pipeline-reports/server/archive.ts`)
-- chama esta função a cada minuto com service-role. Ela é a UNICA
-- rotina que arquiva em massa, e é idempotente: o predicado
-- `archived_at IS NULL` garante que rodar de novo não move nada.
--
-- "Stuck" = o card está na etapa alvo e o ÚLTIMO evento dele na
-- etapa é mais antigo que N horas. Usa o log, não `updated_at` —
-- um card que só teve o valor editado NÃO é arquivado antes da
-- conta, porque a etapa não mudou.

CREATE OR REPLACE FUNCTION public.adapto_archive_stale_deals(
  p_account_id UUID
) RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_archived INTEGER := 0;
BEGIN
  WITH stale AS (
    SELECT d.id, d.stage_id
    FROM deals d
    JOIN pipelines pl ON pl.id = d.pipeline_id
    WHERE pl.account_id = p_account_id
      AND pl.auto_archive_after_hours IS NOT NULL
      AND pl.auto_archive_stage_id IS NOT NULL
      AND d.stage_id = pl.auto_archive_stage_id
      AND d.status = 'open'
      AND d.archived_at IS NULL
      AND COALESCE(
            (
              SELECT max(e.entered_at)
              FROM adapto_deal_stage_events e
              WHERE e.deal_id = d.id
                AND e.to_stage_id = d.stage_id
                AND e.event_kind IN ('created', 'moved', 'reopened')
            ),
            d.created_at
          ) <= now() - make_interval(hours => pl.auto_archive_after_hours)
  )
  UPDATE deals d
  SET archived_at = now(),
      archived_from_stage_id = s.stage_id,
      updated_at = now()
  FROM stale s
  WHERE d.id = s.id;

  GET DIAGNOSTICS v_archived = ROW_COUNT;
  RETURN v_archived;
END;
$$;

ALTER FUNCTION public.adapto_archive_stale_deals(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.adapto_archive_stale_deals(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.adapto_archive_stale_deals(UUID) TO service_role;

-- ============================================================
-- 11. GRANT DE LEITURA EXPLICITO
-- ============================================================
-- A migration 064/092 do upstream revoga tabelas novas de
-- `authenticated` por padrão; sem este GRANT + RLS acima, o
-- relatório não lê nada mesmo com política de SELECT.

GRANT SELECT ON public.adapto_deal_stage_events TO authenticated;
