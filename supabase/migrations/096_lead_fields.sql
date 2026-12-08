-- ============================================================
-- 096_lead_fields.sql
--
-- "Dados do lead" — campos personalizados tipados, com seção,
-- ordem e arquivamento, exibidos na barra lateral da Inbox.
--
-- POR QUE ESTENDER `custom_fields` EM VEZ DE CRIAR UMA TABELA NOVA:
-- a tabela já é o catálogo de campos de contato da conta, com RLS
-- correta (admin escreve, agente lê) e valores em
-- `contact_custom_values` (agente escreve). Um segundo catálogo
-- paralelo criaria dois lugares para cadastrar a mesma coisa e
-- deixaria de fora os consumidores que já existem: filtro de
-- disparo (`fetchCustomFieldContactIds`), variáveis de template,
-- ação de automação "Atualizar campo do contato" e exportação CSV.
--
-- O que esta migration faz:
--   1. Acrescenta os metadados que faltavam: `section` (agrupador
--      visual), `sort_order`, `is_required`, `is_active`
--      (arquivamento — ver nota abaixo), `show_in_inbox`,
--      `placeholder`, `help_text` e `applies_to` (escopo futuro
--      por negócio).
--   2. Normaliza `field_type` nulo/inválido para 'text' e cria
--      índice para a leitura do painel.
--   3. REVOGA a exclusão em cascata como caminho normal: o app
--      passa a arquivar (`is_active = false`). A FK de
--      `contact_custom_values` continua com ON DELETE CASCADE (é
--      o comportamento correto para a exclusão definitiva, que
--      agora é deliberada e mostra a contagem de valores antes).
--
-- NÃO adiciona CHECK em `field_type`: a tabela é do upstream e uma
-- constraint fecharia a porta para tipos que ele venha a usar.
-- A validação vive em `src/adapto/lead-fields/rules.ts`.
--
-- Idempotente — seguro re-executar.
-- ============================================================

ALTER TABLE public.custom_fields
  ADD COLUMN IF NOT EXISTS section TEXT,
  ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_required BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS show_in_inbox BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS placeholder TEXT,
  ADD COLUMN IF NOT EXISTS help_text TEXT,
  ADD COLUMN IF NOT EXISTS applies_to TEXT NOT NULL DEFAULT 'contact';

COMMENT ON COLUMN public.custom_fields.is_active IS
  'FALSE = arquivado: some do formulário, preserva os valores históricos em contact_custom_values.';

COMMENT ON COLUMN public.custom_fields.applies_to IS
  'Escopo do campo. Hoje somente ''contact''; reservado para ''deal'' (ficha por negócio).';

COMMENT ON COLUMN public.custom_fields.section IS
  'Agrupador visual do painel (ex.: Qualificação, Financeiro). NULL = sem seção.';

-- A constraint de escopo é nossa, então pode ser fechada.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'custom_fields_applies_to_check'
      AND conrelid = 'public.custom_fields'::regclass
  ) THEN
    ALTER TABLE public.custom_fields
      ADD CONSTRAINT custom_fields_applies_to_check
      CHECK (applies_to IN ('contact', 'deal'));
  END IF;
END $$;

-- `field_type` é opcional na prática: nunca teve CHECK e o insert
-- antigo sempre gravou 'text'. Normaliza nulos para não quebrar o
-- renderer tipado que lê esse valor.
UPDATE public.custom_fields SET field_type = 'text'
  WHERE field_type IS NULL OR btrim(field_type) = '';

-- Ordem inicial pelo mais antigo primeiro, para que a lista de quem
-- já tem campos não apareça embaralhada depois da primeira edição.
WITH ordered AS (
  SELECT id,
         row_number() OVER (PARTITION BY account_id ORDER BY created_at, id) AS pos
  FROM public.custom_fields
  WHERE sort_order = 0
)
UPDATE public.custom_fields cf
SET sort_order = ordered.pos
FROM ordered
WHERE cf.id = ordered.id;

CREATE INDEX IF NOT EXISTS idx_custom_fields_account_active_order
  ON public.custom_fields (account_id, is_active, sort_order);
