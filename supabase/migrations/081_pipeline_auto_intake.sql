-- ============================================================
-- Pipeline Auto-Intake & Active Kanban
--
-- Lets an account opt one pipeline into automatically capturing
-- incoming WhatsApp conversations as open deals, optionally
-- advancing them when an agent replies, and enables Supabase
-- Realtime on `deals` so the Kanban board updates live.
--
-- Idempotent: safe to run multiple times.
-- ============================================================

-- 1. Auto-intake configuration columns on pipelines
ALTER TABLE pipelines
  ADD COLUMN IF NOT EXISTS auto_intake_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_intake_stage_id UUID REFERENCES pipeline_stages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS auto_advance_on_reply_stage_id UUID REFERENCES pipeline_stages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS auto_intake_ignore_groups BOOLEAN NOT NULL DEFAULT true;

-- 2. At most one active auto-intake pipeline per account
CREATE UNIQUE INDEX IF NOT EXISTS idx_pipelines_one_auto_intake_per_account
  ON pipelines (account_id)
  WHERE auto_intake_enabled = true;

-- 3. Fast lookups for inbound dedup and conversation-linked deals
CREATE INDEX IF NOT EXISTS idx_deals_account_contact_open
  ON deals (account_id, contact_id)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS idx_deals_conversation_id
  ON deals (conversation_id)
  WHERE conversation_id IS NOT NULL;

-- 4. Publish `deals` to Supabase Realtime for live Kanban sync
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'deals'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE deals;
  END IF;
END $$;
