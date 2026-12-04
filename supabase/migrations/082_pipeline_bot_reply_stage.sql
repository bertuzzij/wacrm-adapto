-- ============================================================
-- Pipeline Auto-Intake: distinct Bot / AI / Flow / Automation
-- reply stage vs Human CRM Agent reply stage.
--
-- Adds `auto_advance_on_bot_reply_stage_id` on `pipelines` so
-- leads answered by Flows, AI Auto-Reply, or Automations move
-- to their own "In Automated Service" stage, while the existing
-- `auto_advance_on_reply_stage_id` is triggered strictly when a
-- human agent replies through the CRM.
--
-- Idempotent: safe to run multiple times.
-- ============================================================

ALTER TABLE pipelines
  ADD COLUMN IF NOT EXISTS auto_advance_on_bot_reply_stage_id UUID REFERENCES pipeline_stages(id) ON DELETE SET NULL;
