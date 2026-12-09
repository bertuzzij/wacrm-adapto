-- ============================================================
-- 100_flow_set_field.sql
--
-- Adds the 'set_field' node to `flow_nodes.node_type`, so a flow can
-- write a captured answer onto the contact instead of leaving it only
-- in `flow_runs.vars`.
--
-- Why a new node type instead of reusing set_tag + the tag_added
-- automations: that path works today but needs one automation per
-- field, and the tag exists only as a side effect. A node that names
-- the destination field directly makes the flow self-describing —
-- "Coletar resposta → Salvar em: Cidade" reads as one thought.
--
-- No new tables and no new columns: the write targets `contacts`
-- (name/email/company) or `custom_fields` + `contact_custom_values`,
-- both of which already exist. The per-type normalisation happens in
-- `validateFieldValue` (src/adapto/lead-fields/rules.ts), not in SQL,
-- because `custom_fields.field_type` is TEXT without a CHECK on
-- purpose (migration 096).
--
-- Idempotent — safe to re-run. Same drop-and-recreate shape as 016.
-- ============================================================

ALTER TABLE flow_nodes
  DROP CONSTRAINT IF EXISTS flow_nodes_node_type_check;

ALTER TABLE flow_nodes
  ADD CONSTRAINT flow_nodes_node_type_check
  CHECK (node_type IN (
    'start',
    'send_buttons',
    'send_list',
    'send_message',
    'send_media',
    'collect_input',
    'condition',
    'set_tag',
    'set_field',
    'handoff',
    'http_fetch',
    'end'
  ));
