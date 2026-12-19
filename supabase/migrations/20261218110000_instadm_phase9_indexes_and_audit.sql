-- =============================================================================
-- BIOLIO INSTADM PHASE 9 (STAGE 9.10) — SECURITY, RLS FORCE & COMPOSITE
-- HOT-PATH INDEX HARDENING
-- File: supabase/migrations/20261218110000_instadm_phase9_indexes_and_audit.sql
--
-- Forward-only migration:
-- 1. Applies FORCE ROW LEVEL SECURITY consistently across Phase 9 internal
--    maintenance, audit, and isolated upload intent tables.
-- 2. Adds composite hot-path indexes supporting admin queue/health queries,
--    pending Meta data-deletion reconciliation, and operational observability.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_rel TEXT;
BEGIN
  FOREACH v_rel IN ARRAY ARRAY[
    'private_integrations.instadm_maintenance_tasks',
    'private_integrations.instadm_maintenance_runs',
    'private_integrations.instadm_operator_recovery_audit',
    'private_integrations.instadm_notification_deliveries',
    'public.instadm_media_upload_intents'
  ] LOOP
    IF pg_catalog.to_regclass(v_rel) IS NOT NULL THEN
      EXECUTE 'ALTER TABLE ' || v_rel || ' ENABLE ROW LEVEL SECURITY;';
      EXECUTE 'ALTER TABLE ' || v_rel || ' FORCE ROW LEVEL SECURITY;';
    END IF;
  END LOOP;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_instadm_maint_runs_status_started
  ON private_integrations.instadm_maintenance_runs (status, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_instadm_data_deletion_status_requested
  ON public.instadm_data_deletion_requests (status, requested_at ASC);

CREATE INDEX IF NOT EXISTS idx_instadm_deliveries_ws_status_updated
  ON public.instadm_deliveries (workspace_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_ig_connections_mode_status_disc_exp
  ON public.instagram_connections (provider_mode, status, disconnected_at, token_expires_at);

COMMIT;
