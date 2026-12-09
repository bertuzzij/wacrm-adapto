-- ============================================================
-- 098_strategic_insights.sql
--
-- "Indicadores estratégicos": o funil "Do lead à venda" da aba
-- Resultados do Painel. Função NOVA (`dashboard_insights`), paralela
-- à `dashboard_overview` — a assinatura dela é consumida por três
-- migrations e pelo `supabase/ci/verify-schema.sql`, e reescrevê-la
-- para carregar mais um conjunto de números acoplaria dois produtos
-- que evoluem em ritmos diferentes.
--
-- ------------------------------------------------------------------
-- O que "chegou" significa, e por que não usa `first_inbound_at`
-- ------------------------------------------------------------------
-- A intuição seria usar `conversations.first_inbound_at`, que existe
-- desde a 054. Ele não serve como fonte do topo do funil: o carimbo é
-- gravado em `claimFirstInboundMessage`, chamado no caminho
-- fluxos/automações/IA do webhook — que retorna ANTES de gravá-lo
-- quando a conta não tem nenhum desses módulos ligados. Medido na
-- conta de produção: 126 conversas com mensagem de cliente e
-- `first_inbound_at` nulo. `conversations.created_at` é gravado em
-- toda conversa, nasce junto com o primeiro toque (em qualquer
-- direção) e já tem índice desde a 059.
--
-- ------------------------------------------------------------------
-- Os dois grupos do funil
-- ------------------------------------------------------------------
-- O usuário pediu que "novos" e "em acompanhamento" participem do
-- MESMO funil. Como não pode haver sobreposição (senão não é funil):
--
--   Novos            chegada (created_at) dentro do período
--   Acompanhamento   chegou ANTES do período, conversa não fechada
--                    E negócio aberto no pipeline
--
-- A segunda condição do acompanhamento é deliberada. Toda mensagem
-- recebida reabre a conversa fechada (`reopenClosedConversation`), e
-- a conta hoje tem 131 conversas iniciadas por NÓS que nunca são
-- fechadas. Sem o "e negócio aberto", o grupo viraria 243 de 249
-- leads numa janela de 7 dias — a base inteira, não um indicador.
-- Medido: 9 leads em 7d, 3 em 30d com as duas condições.
--
-- ------------------------------------------------------------------
-- Os degraus
-- ------------------------------------------------------------------
-- Cada degrau é estritamente contido no anterior. O filtro é aplicado
-- em cascata (`s3` já exige `s2`, `s4` já exige `s3`), para que o
-- funil seja monotônico por construção e não por sorte dos dados — a
-- primeira versão do desenho contava orçamento > conversaram.
--
--   Chegaram             coorte (novos ∪ acompanhamento)
--   Receberam a 1ª msg   existe mensagem nossa, não falha
--   Responderam          degrau 2 E existe mensagem do cliente
--   Viraram orçamento    degrau 3 E negócio com itens de produto
--                        OU em etapa além da primeira do pipeline
--   Venda                degrau 4 E negócio `won`
--
-- "Orçamento" é a regra híbrida porque o catálogo de produtos tem
-- 1 produto e 1 negócio com itens — a regra pura de itens deixaria o
-- degrau em 1 para 161 leads. "Além da primeira etapa" usa `position`
-- da pipeline, não o nome da etapa: renomear "Proposta enviada" não
-- quebra a métrica.
--
-- ------------------------------------------------------------------
-- Canal
-- ------------------------------------------------------------------
-- `p_channel` filtra por origem: 'all' | 'whatsapp' | 'instagram'. O
-- Instagram tem tabelas próprias (090) e hoje NENHUMA das 7 conversas
-- tem `contact_id` vinculado — logo o funil de Instagram é zero até
-- alguém vincular contatos. A UI avisa em vez de fingir número.
--
-- Idempotente — seguro re-executar.
-- ============================================================

-- Índices que os degraus percorrem. `conversations(account_id, created_at)`
-- já existe desde a 059; faltam os dois do lado de negócios.
CREATE INDEX IF NOT EXISTS idx_deals_account_contact_status
  ON deals (account_id, contact_id, status);

CREATE INDEX IF NOT EXISTS idx_pipeline_stages_pipeline_position
  ON pipeline_stages (pipeline_id, position);

CREATE OR REPLACE FUNCTION public.dashboard_insights(
  p_days INTEGER,
  p_tz TEXT DEFAULT 'UTC',
  p_channel TEXT DEFAULT 'all',
  p_group TEXT DEFAULT 'all',
  p_start TIMESTAMPTZ DEFAULT NULL,
  p_end TIMESTAMPTZ DEFAULT NULL,
  p_step TEXT DEFAULT 'arrived'
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_tz TEXT := 'UTC';
  v_now TIMESTAMPTZ := now();
  v_start TIMESTAMPTZ;
  v_end TIMESTAMPTZ := v_now;
  v_prev_start TIMESTAMPTZ;
  v_prev_end TIMESTAMPTZ;
  v_channel TEXT;
  v_group TEXT;
  v_step TEXT;
  v_result JSONB;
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

  v_channel := lower(coalesce(nullif(btrim(p_channel), ''), 'all'));
  IF v_channel NOT IN ('all', 'whatsapp', 'instagram') THEN
    RAISE EXCEPTION 'p_channel must be one of all, whatsapp, instagram' USING ERRCODE = '22023';
  END IF;

  v_group := lower(coalesce(nullif(btrim(p_group), ''), 'all'));
  IF v_group NOT IN ('all', 'new', 'active') THEN
    RAISE EXCEPTION 'p_group must be one of all, new, active' USING ERRCODE = '22023';
  END IF;

  -- Normaliza para minúsculas porque o payload público usa camelCase
  -- (`firstMessage`) e `lower()` transformaria em `firstmessage`. O
  -- CASE abaixo compara com os rótulos canônicos.
  v_step := coalesce(nullif(btrim(p_step), ''), 'arrived');
  CASE lower(v_step)
    WHEN 'arrived' THEN v_step := 'arrived';
    WHEN 'firstmessage' THEN v_step := 'firstMessage';
    WHEN 'replied' THEN v_step := 'replied';
    WHEN 'quote' THEN v_step := 'quote';
    WHEN 'won' THEN v_step := 'won';
    ELSE RAISE EXCEPTION 'p_step must be one of arrived, firstMessage, replied, quote, won'
      USING ERRCODE = '22023';
  END CASE;

  IF p_tz IS NOT NULL THEN
    BEGIN
      PERFORM v_now AT TIME ZONE p_tz;
      v_tz := p_tz;
    EXCEPTION WHEN invalid_parameter_value THEN
      v_tz := 'UTC';
    END;
  END IF;

  -- Período: preset (p_days) ou intervalo explícito. O personalizado
  -- existe porque a referência oferece "Personalizado" ao lado dos
  -- presets, e porque um funil de aquisição quase sempre é lido entre
  -- duas datas de campanha, não em "últimos N dias".
  IF p_start IS NOT NULL AND p_end IS NOT NULL AND p_start < p_end THEN
    v_start := p_start;
    v_end := p_end;
    v_prev_start := p_start - (p_end - p_start);
    v_prev_end := p_start;
  ELSE
    v_start := (date_trunc('day', v_now AT TIME ZONE v_tz) - make_interval(days => p_days - 1)) AT TIME ZONE v_tz;
    v_end := v_now;
    v_prev_start := v_start - make_interval(days => p_days);
    v_prev_end := v_now - make_interval(days => p_days);
  END IF;

  -- ============================================================
  -- Uma passada só: flags de negócio por contato, coortes dos dois
  -- canais e os degraus. As CTEs são compartilhadas entre WhatsApp e
  -- Instagram justamente para não duplicar a leitura de `deals`.
  -- ============================================================
  WITH first_pos AS (
    SELECT pipeline_id, min(position) AS p0
    FROM pipeline_stages
    GROUP BY pipeline_id
  ),
  deal_flags AS (
    -- Um flag por CONTATO, não por negócio: um contato com dois cards
    -- (medido: 1 na conta de produção) não deve contar duas vezes.
    SELECT
      d.contact_id,
      bool_or(d.status = 'won') AS tem_venda,
      bool_or(d.status = 'open') AS tem_aberto,
      bool_or(
        EXISTS (SELECT 1 FROM deal_products dp WHERE dp.deal_id = d.id)
        OR COALESCE(ps.position, 0) > COALESCE(fp.p0, 0)
      ) AS tem_orcamento
    FROM deals d
    LEFT JOIN pipeline_stages ps ON ps.id = d.stage_id
    LEFT JOIN first_pos fp ON fp.pipeline_id = d.pipeline_id
    WHERE d.account_id = v_account AND d.contact_id IS NOT NULL
    GROUP BY d.contact_id
  ),
  -- `iniciado_por_nos`: a thread nasceu de um envio nosso, sem o
  -- cliente jamais ter escrito. Medido na conta de produção: 131 de
  -- 278 conversas criadas em 30 dias são assim. Contá-las como
  -- "lead que chegou" infla o topo do funil com gente que nunca falou
  -- com a operação — por isso o payload separa os dois totais e a UI
  -- mostra a diferença em vez de somar em silêncio.
  wa_base AS (
    SELECT
      c.id AS conversation_id,
      c.contact_id,
      c.created_at AS arrived_at,
      COALESCE(c.status, 'open') <> 'closed' AS aberta,
      EXISTS (
        SELECT 1 FROM messages m
        WHERE m.conversation_id = c.id
          AND m.sender_type <> 'customer'
          AND m.status <> 'failed'
      ) AS recebeu,
      EXISTS (
        SELECT 1 FROM messages m
        WHERE m.conversation_id = c.id
          AND m.sender_type = 'customer'
      ) AS cliente_falou,
      NOT EXISTS (
        SELECT 1 FROM messages m
        WHERE m.conversation_id = c.id
          AND m.sender_type = 'customer'
      ) AS iniciado_por_nos,
      COALESCE(f.tem_aberto, false) AS deal_aberto,
      COALESCE(f.tem_orcamento, false) AS tem_orcamento,
      COALESCE(f.tem_venda, false) AS tem_venda
    FROM conversations c
    LEFT JOIN deal_flags f ON f.contact_id = c.contact_id
    WHERE c.account_id = v_account
      AND COALESCE(c.kind, 'direct') <> 'group'
  ),
  ig_base AS (
    SELECT
      ic.id AS conversation_id,
      ic.contact_id,
      ic.created_at AS arrived_at,
      COALESCE(ic.status, 'open') <> 'closed' AS aberta,
      EXISTS (
        SELECT 1 FROM adapto_instagram_messages im
        WHERE im.conversation_id = ic.id
          AND im.sender_type = 'agent'
          AND im.status <> 'failed'
      ) AS recebeu,
      EXISTS (
        SELECT 1 FROM adapto_instagram_messages im
        WHERE im.conversation_id = ic.id
          AND im.sender_type = 'customer'
      ) AS cliente_falou,
      NOT EXISTS (
        SELECT 1 FROM adapto_instagram_messages im
        WHERE im.conversation_id = ic.id
          AND im.sender_type = 'customer'
      ) AS iniciado_por_nos,
      COALESCE(f.tem_aberto, false) AS deal_aberto,
      COALESCE(f.tem_orcamento, false) AS tem_orcamento,
      COALESCE(f.tem_venda, false) AS tem_venda
    FROM adapto_instagram_conversations ic
    LEFT JOIN deal_flags f ON f.contact_id = ic.contact_id
    WHERE ic.account_id = v_account
  ),
  -- As duas coortes são disjuntas por construção: o acompanhamento
  -- exige chegada ANTERIOR ao início do período, e "novo" exige
  -- chegada DENTRO dele.
  wa_cohort AS (
    SELECT b.*, (b.arrived_at >= v_start AND b.arrived_at < v_end) AS novo
    FROM wa_base b
    WHERE (b.arrived_at >= v_start AND b.arrived_at < v_end)
       OR (b.arrived_at < v_start AND b.aberta AND b.deal_aberto)
  ),
  ig_cohort AS (
    SELECT b.*, (b.arrived_at >= v_start AND b.arrived_at < v_end) AS novo
    FROM ig_base b
    WHERE (b.arrived_at >= v_start AND b.arrived_at < v_end)
       OR (b.arrived_at < v_start AND b.aberta AND b.deal_aberto)
  ),
  -- Degraus em cascata. `s4` repete `s2`/`s3` na expressão (e não
  -- referencia o alias) porque Postgres não deixa usar alias de
  -- coluna na mesma lista de SELECT.
  wa_steps AS (
    SELECT
      novo, contact_id, conversation_id, arrived_at, iniciado_por_nos,
      true AS s1,
      recebeu AS s2,
      (recebeu AND cliente_falou) AS s3,
      (recebeu AND cliente_falou AND tem_orcamento) AS s4,
      (recebeu AND cliente_falou AND tem_orcamento AND tem_venda) AS s5
    FROM wa_cohort
  ),
  ig_steps AS (
    SELECT
      novo, contact_id, conversation_id, arrived_at, iniciado_por_nos,
      true AS s1,
      recebeu AS s2,
      (recebeu AND cliente_falou) AS s3,
      (recebeu AND cliente_falou AND tem_orcamento) AS s4,
      (recebeu AND cliente_falou AND tem_orcamento AND tem_venda) AS s5
    FROM ig_cohort
  ),
  -- O grupo escolhido recorta o funil INTEIRO (`p_group`), não só a
  -- lista de leads. "Novos" e "Em acompanhamento" têm taxas de
  -- resposta radicalmente diferentes — misturá-las num número só era
  -- justamente o que o usuário pediu para separar.
  wa_sel AS (
    SELECT * FROM wa_steps
    WHERE v_group = 'all' OR (v_group = 'new') = novo
  ),
  ig_sel AS (
    SELECT * FROM ig_steps
    WHERE v_group = 'all' OR (v_group = 'new') = novo
  ),
  counts AS (
    SELECT
      'whatsapp' AS canal,
      (SELECT count(*) FROM wa_sel) AS arrived,
      (SELECT count(*) FROM wa_sel WHERE s2) AS first_message,
      (SELECT count(*) FROM wa_sel WHERE s3) AS replied,
      (SELECT count(*) FROM wa_sel WHERE s4) AS quote,
      (SELECT count(*) FROM wa_sel WHERE s5) AS won,
      -- Comparação com o período anterior só faz sentido para chegadas
      -- novas. Em "acompanhamento" o coorte é, por definição, quem
      -- chegou ANTES da janela: o número anterior seria outro grupo,
      -- não o mesmo medido antes. Devolve 0 e a UI omite o selo.
      CASE WHEN v_group = 'active' THEN 0 ELSE (
        SELECT count(*) FROM wa_sel
        WHERE s1 AND arrived_at >= v_prev_start AND arrived_at < v_prev_end
      ) END AS prev_arrived,
      -- Quebra por grupo: sempre sobre o coorte INTEIRO (sem o filtro
      -- de `p_group`), senão o seletor não teria como mostrar quantos
      -- leads cada opção tem.
      (SELECT count(*) FROM wa_steps WHERE novo) AS g_new_arrived,
      (SELECT count(*) FROM wa_steps WHERE novo AND s2) AS g_new_first_message,
      (SELECT count(*) FROM wa_steps WHERE novo AND s3) AS g_new_replied,
      (SELECT count(*) FROM wa_steps WHERE novo AND s4) AS g_new_quote,
      (SELECT count(*) FROM wa_steps WHERE novo AND s5) AS g_new_won,
      (SELECT count(*) FROM wa_steps WHERE NOT novo) AS g_active_arrived,
      (SELECT count(*) FROM wa_steps WHERE NOT novo AND s2) AS g_active_first_message,
      (SELECT count(*) FROM wa_steps WHERE NOT novo AND s3) AS g_active_replied,
      (SELECT count(*) FROM wa_steps WHERE NOT novo AND s4) AS g_active_quote,
      (SELECT count(*) FROM wa_steps WHERE NOT novo AND s5) AS g_active_won,
      (SELECT count(*) FROM wa_sel WHERE iniciado_por_nos) AS iniciados_por_nos
    UNION ALL
    SELECT
      'instagram',
      (SELECT count(*) FROM ig_sel),
      (SELECT count(*) FROM ig_sel WHERE s2),
      (SELECT count(*) FROM ig_sel WHERE s3),
      (SELECT count(*) FROM ig_sel WHERE s4),
      (SELECT count(*) FROM ig_sel WHERE s5),
      CASE WHEN v_group = 'active' THEN 0 ELSE (
        SELECT count(*) FROM ig_sel
        WHERE s1 AND arrived_at >= v_prev_start AND arrived_at < v_prev_end
      ) END,
      (SELECT count(*) FROM ig_steps WHERE novo),
      (SELECT count(*) FROM ig_steps WHERE novo AND s2),
      (SELECT count(*) FROM ig_steps WHERE novo AND s3),
      (SELECT count(*) FROM ig_steps WHERE novo AND s4),
      (SELECT count(*) FROM ig_steps WHERE novo AND s5),
      (SELECT count(*) FROM ig_steps WHERE NOT novo),
      (SELECT count(*) FROM ig_steps WHERE NOT novo AND s2),
      (SELECT count(*) FROM ig_steps WHERE NOT novo AND s3),
      (SELECT count(*) FROM ig_steps WHERE NOT novo AND s4),
      (SELECT count(*) FROM ig_steps WHERE NOT novo AND s5),
      (SELECT count(*) FROM ig_sel WHERE iniciado_por_nos)
  ),
  totals AS (
    SELECT
      sum(arrived) AS arrived,
      sum(first_message) AS first_message,
      sum(replied) AS replied,
      sum(quote) AS quote,
      sum(won) AS won,
      sum(g_new_arrived) AS g_new_arrived,
      sum(g_new_first_message) AS g_new_first_message,
      sum(g_new_replied) AS g_new_replied,
      sum(g_new_quote) AS g_new_quote,
      sum(g_new_won) AS g_new_won,
      sum(g_active_arrived) AS g_active_arrived,
      sum(g_active_first_message) AS g_active_first_message,
      sum(g_active_replied) AS g_active_replied,
      sum(g_active_quote) AS g_active_quote,
      sum(g_active_won) AS g_active_won,
      sum(prev_arrived) AS prev_arrived,
      sum(iniciados_por_nos) AS iniciados_por_nos
    FROM counts
  ),
  -- Serializa os cinco degraus de uma linha de `counts` (ou de
  -- `totals`, que tem as mesmas colunas). Uma função inline em vez de
  -- três literais quase idênticos.
  steps_of AS (
    SELECT
      canal,
      jsonb_build_array(
        jsonb_build_object('key', 'arrived', 'count', arrived::int, 'previousCount', prev_arrived::int),
        jsonb_build_object('key', 'firstMessage', 'count', first_message::int, 'previousCount', 0),
        jsonb_build_object('key', 'replied', 'count', replied::int, 'previousCount', 0),
        jsonb_build_object('key', 'quote', 'count', quote::int, 'previousCount', 0),
        jsonb_build_object('key', 'won', 'count', won::int, 'previousCount', 0)
      ) AS payload,
      jsonb_build_object(
        'new', jsonb_build_object(
          'arrived', g_new_arrived::int,
          'firstMessage', g_new_first_message::int,
          'replied', g_new_replied::int,
          'quote', g_new_quote::int,
          'won', g_new_won::int
        ),
        'active', jsonb_build_object(
          'arrived', g_active_arrived::int,
          'firstMessage', g_active_first_message::int,
          'replied', g_active_replied::int,
          'quote', g_active_quote::int,
          'won', g_active_won::int
        )
      ) AS groups_payload,
      iniciados_por_nos::int AS iniciados_por_nos
    FROM counts
    UNION ALL
    SELECT
      'all',
      jsonb_build_array(
        jsonb_build_object('key', 'arrived', 'count', arrived::int, 'previousCount', prev_arrived::int),
        jsonb_build_object('key', 'firstMessage', 'count', first_message::int, 'previousCount', 0),
        jsonb_build_object('key', 'replied', 'count', replied::int, 'previousCount', 0),
        jsonb_build_object('key', 'quote', 'count', quote::int, 'previousCount', 0),
        jsonb_build_object('key', 'won', 'count', won::int, 'previousCount', 0)
      ),
      jsonb_build_object(
        'new', jsonb_build_object(
          'arrived', g_new_arrived::int,
          'firstMessage', g_new_first_message::int,
          'replied', g_new_replied::int,
          'quote', g_new_quote::int,
          'won', g_new_won::int
        ),
        'active', jsonb_build_object(
          'arrived', g_active_arrived::int,
          'firstMessage', g_active_first_message::int,
          'replied', g_active_replied::int,
          'quote', g_active_quote::int,
          'won', g_active_won::int
        )
      ),
      iniciados_por_nos::int
    FROM totals
  )
  SELECT jsonb_build_object(
    'generatedAt', v_now,
    'timeZone', v_tz,
    'days', p_days,
    'channel', v_channel,
    'group', v_group,
    'periodStart', v_start,
    'periodEnd', v_end,
    'previousStart', v_prev_start,
    'previousEnd', v_prev_end,
    'custom', (p_start IS NOT NULL AND p_end IS NOT NULL),
    -- Degraus do canal selecionado. 'all' soma os dois funis degrau a
    -- degrau; somar é correto porque as coortes são de tabelas
    -- diferentes (o mesmo contato pode ter as duas, mas são threads
    -- distintas e cada uma conta a própria chegada).
    'steps', (SELECT payload FROM steps_of WHERE canal = v_channel),
    'groups', jsonb_build_object(
      'new', ((SELECT groups_payload FROM steps_of WHERE canal = v_channel) -> 'new' ->> 'arrived')::int,
      'active', ((SELECT groups_payload FROM steps_of WHERE canal = v_channel) -> 'active' ->> 'arrived')::int
    ),
    -- Contagem por grupo em cada degrau. O seletor "Todos | Novos |
    -- Em acompanhamento" mostra estes números; a UI não recalcula.
    'groupSteps', (SELECT groups_payload FROM steps_of WHERE canal = v_channel),
    -- Amostra para o "Ver leads" do degrau clicado (`p_step`), já
    -- recortada pelo grupo (`p_group`) e pelo canal. Sem o `p_step`, a
    -- lista mostraria sempre os mesmos 50 leads independentemente de
    -- qual degrau o usuário clicou — o "Ver leads" do degrau "Venda"
    -- precisa listar quem fechou, não quem chegou.
    'sample', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'contactId', s.contact_id,
        'conversationId', s.conversation_id,
        'name', ct.name,
        'phone', ct.phone,
        'arrivedAt', s.arrived_at,
        'group', CASE WHEN s.novo THEN 'new' ELSE 'active' END,
        'initiatedByUs', s.iniciado_por_nos
      ) ORDER BY s.arrived_at DESC, s.conversation_id)
      FROM (
        SELECT * FROM wa_sel
        WHERE v_channel IN ('all', 'whatsapp')
          AND CASE v_step
            WHEN 'firstMessage' THEN s2
            WHEN 'replied' THEN s3
            WHEN 'quote' THEN s4
            WHEN 'won' THEN s5
            ELSE s1
          END
        ORDER BY arrived_at DESC, conversation_id
        LIMIT 50
      ) s
      LEFT JOIN contacts ct ON ct.id = s.contact_id
    ), '[]'::jsonb),
    -- Topo de funil que NÃO é lead: threads que nós abrimos e o
    -- cliente nunca respondeu. Aparece como linha informativa sob o
    -- primeiro degrau, para o total não mentir.
    'initiatedByUs', (SELECT iniciados_por_nos::int FROM steps_of WHERE canal = v_channel),
    'instagramLinkedContacts', (
      SELECT count(*) FROM adapto_instagram_conversations
      WHERE account_id = v_account AND contact_id IS NOT NULL
    )
  ) INTO v_result;

  RETURN v_result;
END;
$$;

ALTER FUNCTION public.dashboard_insights(INTEGER, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.dashboard_insights(INTEGER, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dashboard_insights(INTEGER, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) TO authenticated;
