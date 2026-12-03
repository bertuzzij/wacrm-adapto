-- ============================================================
-- 080_waha_lid_map_and_system_errors.sql
--
-- 1. `waha_lid_map`: cache persistente LID -> telefone por conta.
--    Quando um evento do WAHA (motor GOWS) chega com `SenderAlt` /
--    `RecipientAlt` ou é resolvido via `/api/{session}/lids/{lid}`,
--    gravamos o vínculo aqui. Assim, se o túnel ou o WAHA oscilar
--    mais tarde e um evento vier só com `@lid`, o CRM resolve
--    localmente sem perder a mensagem.
--
-- 2. `adapto_system_errors`: registro persistente de erros de
--    processamento/integração (ex.: falha de conversão de LID,
--    WAHA inacessível, erro de webhook), com payload sanitizado
--    para exibição na Central de Erros (`/errors`) e reprocessamento
--    manual/em lote pelo admin.
--
-- Idempotente — seguro re-executar.
-- ============================================================

CREATE TABLE IF NOT EXISTS waha_lid_map (
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  lid TEXT NOT NULL,
  phone TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'payload',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, lid)
);

CREATE INDEX IF NOT EXISTS idx_waha_lid_map_account_phone
  ON waha_lid_map (account_id, phone);

COMMENT ON TABLE waha_lid_map IS
  'Cache local LID (@lid) -> telefone (dígitos) por conta, alimentado pelo webhook WAHA.';

ALTER TABLE waha_lid_map ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "waha_lid_map_select_account" ON waha_lid_map;
CREATE POLICY "waha_lid_map_select_account"
  ON waha_lid_map
  FOR SELECT
  USING (
    account_id = (
      SELECT account_id FROM profiles WHERE user_id = auth.uid()
    )
  );

-- Escrita em `waha_lid_map` acontece pelo webhook (service role).
-- Admins/owners também podem inserir/atualizar manualmente se necessário.
DROP POLICY IF EXISTS "waha_lid_map_admin_write" ON waha_lid_map;
CREATE POLICY "waha_lid_map_admin_write"
  ON waha_lid_map
  FOR ALL
  USING (
    account_id = (
      SELECT account_id FROM profiles
      WHERE user_id = auth.uid()
        AND account_role IN ('owner', 'admin')
    )
  )
  WITH CHECK (
    account_id = (
      SELECT account_id FROM profiles
      WHERE user_id = auth.uid()
        AND account_role IN ('owner', 'admin')
    )
  );

-- ============================================================
-- adapto_system_errors
-- ============================================================

CREATE TABLE IF NOT EXISTS adapto_system_errors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'waha_webhook',
  category TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'error' CHECK (severity IN ('error', 'warning')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  event_type TEXT,
  sender_ref TEXT,
  sender_name TEXT,
  message_preview TEXT,
  error_code TEXT NOT NULL,
  error_message TEXT NOT NULL,
  diagnostics JSONB,
  raw_payload JSONB,
  retry_count INTEGER NOT NULL DEFAULT 0,
  last_retry_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  resolved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_adapto_system_errors_account_status_created
  ON adapto_system_errors (account_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_adapto_system_errors_account_created
  ON adapto_system_errors (account_id, created_at DESC);

COMMENT ON TABLE adapto_system_errors IS
  'Erros de processamento de integração/webhook do CRM, com payload salvo para diagnóstico e reprocessamento.';

ALTER TABLE adapto_system_errors ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "adapto_system_errors_select_account" ON adapto_system_errors;
CREATE POLICY "adapto_system_errors_select_account"
  ON adapto_system_errors
  FOR SELECT
  USING (
    account_id = (
      SELECT account_id FROM profiles WHERE user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "adapto_system_errors_update_admin" ON adapto_system_errors;
CREATE POLICY "adapto_system_errors_update_admin"
  ON adapto_system_errors
  FOR UPDATE
  USING (
    account_id = (
      SELECT account_id FROM profiles
      WHERE user_id = auth.uid()
        AND account_role IN ('owner', 'admin')
    )
  )
  WITH CHECK (
    account_id = (
      SELECT account_id FROM profiles
      WHERE user_id = auth.uid()
        AND account_role IN ('owner', 'admin')
    )
  );
