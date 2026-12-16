-- =============================================================================
-- BIOLIO INSTADM PHASE 2 — FOREIGN KEY INDEX REMEDIATION (FORWARD-ONLY)
-- File: supabase/migrations/20261216020000_instadm_fk_index_remediation.sql
--
-- Purpose:
--   Adds the missing leading-column B-tree indexes for composite and non-partial
--   foreign keys introduced in 20261216010000_instadm_schema_queues_and_rls.sql
--   without modifying any already-applied migration or existing constraints:
--   1. public.instadm_rule_versions (rule_id, workspace_id)
--   2. public.instadm_tracked_links (rule_id, workspace_id)
--   3. public.instadm_deliveries (rule_id, workspace_id)
--   4. public.instadm_once_per_contact (rule_id, workspace_id)
--   5. public.instadm_workspace_invitations (workspace_id) [full non-partial FK index]
-- =============================================================================

BEGIN;

CREATE INDEX IF NOT EXISTS idx_fk_instadm_rule_versions_rule_ws
  ON public.instadm_rule_versions (rule_id, workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_instadm_tracked_links_rule_ws
  ON public.instadm_tracked_links (rule_id, workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_instadm_deliveries_rule_ws
  ON public.instadm_deliveries (rule_id, workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_instadm_once_per_contact_rule_ws
  ON public.instadm_once_per_contact (rule_id, workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_instadm_invitations_workspace
  ON public.instadm_workspace_invitations (workspace_id);

COMMIT;
