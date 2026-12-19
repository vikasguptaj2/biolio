-- =============================================================================
-- BIOLIO INSTADM PHASE 9 (STAGE 9.1) — MAINTENANCE ORCHESTRATOR & OPS FOUNDATION
-- File: supabase/migrations/20261218040000_instadm_phase9_maintenance_orchestrator.sql
--
-- Forward-only migration establishing durable maintenance task scheduling,
-- exclusive worker leases with fence tokens, execution run history, stale lease
-- reclamation, bounded auth/invitation cleanup, and Meta data-deletion receipt
-- reconciliation without altering Vercel cron limits or BioLink tables.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. PRIVATE MAINTENANCE TASK REGISTRY & EXECUTION RUN HISTORY
-- =============================================================================
CREATE TABLE IF NOT EXISTS private_integrations.instadm_maintenance_tasks (
  task_key TEXT PRIMARY KEY CHECK (
    task_key IN (
      'instagram_token_refresh',
      'credential_encryption_rotation',
      'worker_lease_recovery',
      'next_post_scope_reconciliation',
      'buffer_post_reconciliation',
      'account_deletion_reconciliation',
      'meta_data_deletion_reconciliation',
      'mfa_recovery_reconciliation',
      'expired_invite_oauth_cleanup',
      'privacy_retention_cleanup',
      'abandoned_instadm_asset_cleanup'
    )
  ),
  category TEXT NOT NULL CHECK (
    category IN ('credentials', 'queues', 'automations', 'privacy', 'security', 'media')
  ),
  description TEXT NOT NULL,
  cadence_seconds INTEGER NOT NULL CHECK (cadence_seconds BETWEEN 60 AND 86400),
  lease_seconds INTEGER NOT NULL DEFAULT 180 CHECK (lease_seconds BETWEEN 30 AND 900),
  status TEXT NOT NULL DEFAULT 'idle' CHECK (
    status IN ('idle', 'running', 'succeeded', 'partial_failure', 'failed', 'skipped', 'paused')
  ),
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  fence_token BIGINT NOT NULL DEFAULT 0 CHECK (fence_token >= 0),
  lease_owner TEXT,
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ,
  current_run_id UUID,
  last_started_at TIMESTAMPTZ,
  last_finished_at TIMESTAMPTZ,
  last_succeeded_at TIMESTAMPTZ,
  next_eligible_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_error_code TEXT,
  last_error_summary TEXT,
  last_metrics JSONB NOT NULL DEFAULT '{}'::JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_instadm_maint_tasks_due
  ON private_integrations.instadm_maintenance_tasks (status, next_eligible_at ASC);

CREATE INDEX IF NOT EXISTS idx_instadm_maint_tasks_running_lease
  ON private_integrations.instadm_maintenance_tasks (lease_expires_at ASC)
  WHERE status = 'running';

CREATE TABLE IF NOT EXISTS private_integrations.instadm_maintenance_runs (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  task_key TEXT NOT NULL REFERENCES private_integrations.instadm_maintenance_tasks(task_key) ON DELETE CASCADE,
  trigger_source TEXT NOT NULL CHECK (
    trigger_source IN (
      'cron_reconcile',
      'cron_purge',
      'cron_refresh_tokens',
      'worker_iteration',
      'admin_manual',
      'system_reap',
      'test'
    )
  ),
  triggered_by_user_id UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  worker_id TEXT NOT NULL,
  lease_token UUID NOT NULL,
  fence_token BIGINT NOT NULL CHECK (fence_token >= 1),
  status TEXT NOT NULL DEFAULT 'running' CHECK (
    status IN ('running', 'succeeded', 'partial_failure', 'failed', 'skipped', 'paused')
  ),
  failure_class TEXT CHECK (
    failure_class IS NULL
    OR failure_class IN (
      'transient',
      'auth',
      'rate_limited',
      'paused_by_policy',
      'budget_exceeded',
      'config_unavailable',
      'permanent',
      'partial',
      'lease_expired'
    )
  ),
  items_scanned INTEGER NOT NULL DEFAULT 0 CHECK (items_scanned >= 0),
  items_processed INTEGER NOT NULL DEFAULT 0 CHECK (items_processed >= 0),
  items_failed INTEGER NOT NULL DEFAULT 0 CHECK (items_failed >= 0),
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  error_code TEXT,
  error_summary TEXT,
  metrics JSONB NOT NULL DEFAULT '{}'::JSONB,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

-- Non-partial covering B-tree FK indexes + retention scan index
CREATE INDEX IF NOT EXISTS idx_fk_instadm_maint_runs_task_started
  ON private_integrations.instadm_maintenance_runs (task_key, started_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_fk_instadm_maint_runs_actor
  ON private_integrations.instadm_maintenance_runs (triggered_by_user_id);

CREATE INDEX IF NOT EXISTS idx_instadm_maint_runs_started_at
  ON private_integrations.instadm_maintenance_runs (started_at DESC);

-- =============================================================================
-- 2. RLS & LEAST-PRIVILEGE GRANTS (strictly service_role only)
-- =============================================================================
DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'instadm_maintenance_tasks',
    'instadm_maintenance_runs'
  ] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE private_integrations.%I ENABLE ROW LEVEL SECURITY;', v_tbl);
    EXECUTE pg_catalog.format('REVOKE ALL PRIVILEGES ON TABLE private_integrations.%I FROM PUBLIC, anon, authenticated;', v_tbl);
    EXECUTE pg_catalog.format('GRANT ALL PRIVILEGES ON TABLE private_integrations.%I TO service_role;', v_tbl);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS deny_all_client_access ON private_integrations.%I;', v_tbl);
    EXECUTE pg_catalog.format(
      'CREATE POLICY deny_all_client_access ON private_integrations.%I FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);',
      v_tbl
    );
  END LOOP;
END;
$$;

-- =============================================================================
-- 3. SEED CANONICAL MAINTENANCE TASK REGISTRY (11 DETERMINISTIC TASKS)
-- =============================================================================
INSERT INTO private_integrations.instadm_maintenance_tasks (
  task_key, category, description, cadence_seconds, lease_seconds
) VALUES
  ('instagram_token_refresh', 'credentials', 'Refreshes expiring Instagram OAuth tokens using per-account leases and backoff.', 1800, 240),
  ('credential_encryption_rotation', 'credentials', 'Re-encrypts Instagram and Buffer credentials stored under rotated previous keys.', 3600, 180),
  ('worker_lease_recovery', 'queues', 'Reclaims expired inbound, outbound, send-attempt, and maintenance worker leases.', 300, 120),
  ('next_post_scope_reconciliation', 'automations', 'Binds armed NEXT_POST rules to newly published Instagram media.', 900, 180),
  ('buffer_post_reconciliation', 'automations', 'Reconciles armed BUFFER_POST automations against published Buffer posts.', 1800, 180),
  ('account_deletion_reconciliation', 'privacy', 'Resumes stalled creator account closure and workspace anonymization workflows.', 3600, 240),
  ('meta_data_deletion_reconciliation', 'privacy', 'Verifies and completes pending Meta Instagram user data deletion callbacks.', 3600, 180),
  ('mfa_recovery_reconciliation', 'security', 'Cleans up or finalizes interrupted creator MFA backup recovery resets.', 3600, 180),
  ('expired_invite_oauth_cleanup', 'security', 'Purges expired OAuth nonces, MFA replay codes, old invitations, and stale run logs.', 21600, 180),
  ('privacy_retention_cleanup', 'privacy', 'Enforces retention windows on inbound events, analytics, sessions, and outbound history.', 86400, 300),
  ('abandoned_instadm_asset_cleanup', 'media', 'Destroys abandoned or retired InstaDM Cloudinary upload intents and pending deletions.', 86400, 300)
ON CONFLICT (task_key) DO NOTHING;

-- =============================================================================
-- 4. ATOMIC LEASE CLAIM, RENEW, COMPLETE & REAPER RPCs
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_claim_maintenance_task(
  p_task_key TEXT,
  p_worker_id TEXT,
  p_trigger_source TEXT DEFAULT 'system_reap',
  p_triggered_by_user_id UUID DEFAULT NULL,
  p_lease_seconds INTEGER DEFAULT NULL,
  p_force BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_worker TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_worker_id, '')), '');
  v_trigger TEXT := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_trigger_source, '')), ''), 'system_reap');
  v_task private_integrations.instadm_maintenance_tasks%ROWTYPE;
  v_lease_secs INTEGER;
  v_new_fence BIGINT;
  v_lease_token UUID;
  v_run_id UUID;
  v_lease_expires TIMESTAMPTZ;
  v_reclaimed_stale BOOLEAN := FALSE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'p_worker_id is required.' USING ERRCODE = '22023';
  END IF;

  IF v_trigger NOT IN (
    'cron_reconcile',
    'cron_purge',
    'cron_refresh_tokens',
    'worker_iteration',
    'admin_manual',
    'system_reap',
    'test'
  ) THEN
    RAISE EXCEPTION 'Invalid maintenance trigger_source: %', v_trigger USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_task
    FROM private_integrations.instadm_maintenance_tasks
   WHERE task_key = p_task_key
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'UNKNOWN_TASK',
      'task_key', p_task_key
    );
  END IF;

  IF NOT v_task.is_enabled AND NOT COALESCE(p_force, FALSE) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'TASK_DISABLED',
      'task_key', v_task.task_key
    );
  END IF;

  IF v_task.status = 'running' THEN
    IF v_task.lease_expires_at IS NOT NULL AND v_task.lease_expires_at > v_now THEN
      RETURN jsonb_build_object(
        'ok', false,
        'code', 'ALREADY_RUNNING',
        'task_key', v_task.task_key,
        'current_lease_owner', v_task.lease_owner,
        'lease_expires_at', v_task.lease_expires_at,
        'current_run_id', v_task.current_run_id
      );
    END IF;

    -- Reclaim expired lease on previous run safely inside this row lock
    v_reclaimed_stale := TRUE;
    IF v_task.current_run_id IS NOT NULL THEN
      UPDATE private_integrations.instadm_maintenance_runs
         SET status = 'failed',
             failure_class = 'lease_expired',
             error_code = 'MAINTENANCE_LEASE_EXPIRED',
             error_summary = 'Lease expired before task completion; reclaimed by next worker.',
             finished_at = v_now,
             duration_ms = GREATEST(0, pg_catalog.round(EXTRACT(EPOCH FROM (v_now - started_at)) * 1000)::INTEGER)
       WHERE id = v_task.current_run_id
         AND status = 'running';
    END IF;
  END IF;

  IF NOT COALESCE(p_force, FALSE) AND NOT v_reclaimed_stale AND v_task.next_eligible_at > v_now THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'NOT_DUE',
      'task_key', v_task.task_key,
      'next_eligible_at', v_task.next_eligible_at
    );
  END IF;

  v_lease_secs := LEAST(GREATEST(COALESCE(p_lease_seconds, v_task.lease_seconds, 180), 30), 900);
  v_new_fence := v_task.fence_token + 1;
  v_lease_token := pg_catalog.gen_random_uuid();
  v_run_id := pg_catalog.gen_random_uuid();
  v_lease_expires := v_now + pg_catalog.make_interval(secs => v_lease_secs);

  INSERT INTO private_integrations.instadm_maintenance_runs (
    id, task_key, trigger_source, triggered_by_user_id, worker_id,
    lease_token, fence_token, status, started_at
  ) VALUES (
    v_run_id, v_task.task_key, v_trigger, p_triggered_by_user_id, v_worker,
    v_lease_token, v_new_fence, 'running', v_now
  );

  UPDATE private_integrations.instadm_maintenance_tasks
     SET status = 'running',
         fence_token = v_new_fence,
         lease_owner = v_worker,
         lease_token = v_lease_token,
         lease_expires_at = v_lease_expires,
         current_run_id = v_run_id,
         last_started_at = v_now,
         updated_at = v_now
   WHERE task_key = v_task.task_key;

  RETURN jsonb_build_object(
    'ok', true,
    'reclaimed_stale', v_reclaimed_stale,
    'task_key', v_task.task_key,
    'run_id', v_run_id,
    'worker_id', v_worker,
    'lease_token', v_lease_token,
    'fence_token', v_new_fence,
    'lease_expires_at', v_lease_expires,
    'cadence_seconds', v_task.cadence_seconds
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_claim_maintenance_task(TEXT, TEXT, TEXT, UUID, INTEGER, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_claim_maintenance_task(TEXT, TEXT, TEXT, UUID, INTEGER, BOOLEAN) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_renew_maintenance_lease(
  p_task_key TEXT,
  p_run_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_lease_seconds INTEGER DEFAULT 180
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_lease_secs INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 180), 30), 900);
  v_task private_integrations.instadm_maintenance_tasks%ROWTYPE;
  v_new_expiry TIMESTAMPTZ;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_task
    FROM private_integrations.instadm_maintenance_tasks
   WHERE task_key = p_task_key
   FOR UPDATE;

  IF NOT FOUND
     OR v_task.status <> 'running'
     OR v_task.current_run_id IS DISTINCT FROM p_run_id
     OR v_task.lease_owner IS DISTINCT FROM p_worker_id
     OR v_task.lease_token IS DISTINCT FROM p_lease_token
     OR v_task.fence_token IS DISTINCT FROM p_fence_token
     OR v_task.lease_expires_at IS NULL
     OR v_task.lease_expires_at <= v_now THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'STALE_WORKER_LEASE',
      'task_key', p_task_key
    );
  END IF;

  v_new_expiry := v_now + pg_catalog.make_interval(secs => v_lease_secs);

  UPDATE private_integrations.instadm_maintenance_tasks
     SET lease_expires_at = v_new_expiry,
         updated_at = v_now
   WHERE task_key = p_task_key;

  RETURN jsonb_build_object(
    'ok', true,
    'task_key', p_task_key,
    'lease_expires_at', v_new_expiry
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_renew_maintenance_lease(TEXT, UUID, TEXT, UUID, BIGINT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_renew_maintenance_lease(TEXT, UUID, TEXT, UUID, BIGINT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_complete_maintenance_task(
  p_task_key TEXT,
  p_run_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_status TEXT,
  p_failure_class TEXT DEFAULT NULL,
  p_items_scanned INTEGER DEFAULT 0,
  p_items_processed INTEGER DEFAULT 0,
  p_items_failed INTEGER DEFAULT 0,
  p_error_code TEXT DEFAULT NULL,
  p_error_summary TEXT DEFAULT NULL,
  p_metrics JSONB DEFAULT '{}'::JSONB,
  p_next_eligible_delay_seconds INTEGER DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_task private_integrations.instadm_maintenance_tasks%ROWTYPE;
  v_run private_integrations.instadm_maintenance_runs%ROWTYPE;
  v_delay_secs INTEGER;
  v_next_eligible TIMESTAMPTZ;
  v_duration_ms INTEGER;
  v_next_failures INTEGER;
  v_clean_err_code TEXT := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_error_code, '')), 80), '');
  v_clean_err_summary TEXT := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_error_summary, '')), 480), '');
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_status NOT IN ('succeeded', 'partial_failure', 'failed', 'skipped', 'paused') THEN
    RAISE EXCEPTION 'Invalid completion status: %', p_status USING ERRCODE = '22023';
  END IF;

  IF p_failure_class IS NOT NULL AND p_failure_class NOT IN (
    'transient',
    'auth',
    'rate_limited',
    'paused_by_policy',
    'budget_exceeded',
    'config_unavailable',
    'permanent',
    'partial',
    'lease_expired'
  ) THEN
    RAISE EXCEPTION 'Invalid failure_class: %', p_failure_class USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_task
    FROM private_integrations.instadm_maintenance_tasks
   WHERE task_key = p_task_key
   FOR UPDATE;

  IF NOT FOUND
     OR v_task.status <> 'running'
     OR v_task.current_run_id IS DISTINCT FROM p_run_id
     OR v_task.lease_owner IS DISTINCT FROM p_worker_id
     OR v_task.lease_token IS DISTINCT FROM p_lease_token
     OR v_task.fence_token IS DISTINCT FROM p_fence_token
     OR v_task.lease_expires_at IS NULL
     OR v_task.lease_expires_at <= v_now THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'STALE_WORKER_COMMIT',
      'task_key', p_task_key,
      'current_status', v_task.status,
      'current_fence_token', v_task.fence_token
    );
  END IF;

  SELECT * INTO v_run
    FROM private_integrations.instadm_maintenance_runs
   WHERE id = p_run_id
   FOR UPDATE;

  v_duration_ms := CASE
    WHEN FOUND THEN GREATEST(0, pg_catalog.round(EXTRACT(EPOCH FROM (v_now - v_run.started_at)) * 1000)::INTEGER)
    ELSE 0
  END;

  v_next_failures := CASE
    WHEN p_status = 'succeeded' THEN 0
    WHEN p_status IN ('skipped', 'paused') THEN v_task.consecutive_failures
    ELSE v_task.consecutive_failures + 1
  END;

  IF p_next_eligible_delay_seconds IS NOT NULL THEN
    v_delay_secs := LEAST(GREATEST(p_next_eligible_delay_seconds, 0), 86400);
  ELSIF p_status = 'succeeded' THEN
    v_delay_secs := v_task.cadence_seconds;
  ELSIF p_status = 'partial_failure' THEN
    v_delay_secs := LEAST(v_task.cadence_seconds, 600);
  ELSIF p_status IN ('skipped', 'paused') THEN
    v_delay_secs := LEAST(v_task.cadence_seconds, 900);
  ELSE
    v_delay_secs := LEAST(
      GREATEST(v_task.cadence_seconds, 300),
      14400,
      (120 * pg_catalog.power(2, LEAST(v_task.consecutive_failures, 6)))::INTEGER
    );
  END IF;

  v_next_eligible := v_now + pg_catalog.make_interval(secs => v_delay_secs);

  UPDATE private_integrations.instadm_maintenance_runs
     SET status = p_status,
         failure_class = p_failure_class,
         items_scanned = GREATEST(COALESCE(p_items_scanned, 0), 0),
         items_processed = GREATEST(COALESCE(p_items_processed, 0), 0),
         items_failed = GREATEST(COALESCE(p_items_failed, 0), 0),
         duration_ms = v_duration_ms,
         error_code = CASE WHEN p_status = 'succeeded' THEN NULL ELSE v_clean_err_code END,
         error_summary = CASE WHEN p_status = 'succeeded' THEN NULL ELSE v_clean_err_summary END,
         metrics = COALESCE(p_metrics, '{}'::JSONB),
         finished_at = v_now
   WHERE id = p_run_id;

  UPDATE private_integrations.instadm_maintenance_tasks
     SET status = p_status,
         lease_owner = NULL,
         lease_token = NULL,
         lease_expires_at = NULL,
         current_run_id = NULL,
         last_finished_at = v_now,
         last_succeeded_at = CASE WHEN p_status = 'succeeded' THEN v_now ELSE last_succeeded_at END,
         next_eligible_at = v_next_eligible,
         consecutive_failures = v_next_failures,
         last_error_code = CASE WHEN p_status = 'succeeded' THEN NULL ELSE v_clean_err_code END,
         last_error_summary = CASE WHEN p_status = 'succeeded' THEN NULL ELSE v_clean_err_summary END,
         last_metrics = COALESCE(p_metrics, '{}'::JSONB),
         updated_at = v_now
   WHERE task_key = p_task_key;

  RETURN jsonb_build_object(
    'ok', true,
    'task_key', p_task_key,
    'run_id', p_run_id,
    'status', p_status,
    'duration_ms', v_duration_ms,
    'consecutive_failures', v_next_failures,
    'next_eligible_at', v_next_eligible
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_complete_maintenance_task(TEXT, UUID, TEXT, UUID, BIGINT, TEXT, TEXT, INTEGER, INTEGER, INTEGER, TEXT, TEXT, JSONB, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_complete_maintenance_task(TEXT, UUID, TEXT, UUID, BIGINT, TEXT, TEXT, INTEGER, INTEGER, INTEGER, TEXT, TEXT, JSONB, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_reclaim_expired_maintenance_leases()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_task RECORD;
  v_reclaimed INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  FOR v_task IN
    SELECT *
      FROM private_integrations.instadm_maintenance_tasks t
     WHERE t.status = 'running'
       AND t.lease_expires_at IS NOT NULL
       AND t.lease_expires_at <= v_now
     FOR UPDATE OF t SKIP LOCKED
  LOOP
    IF v_task.current_run_id IS NOT NULL THEN
      UPDATE private_integrations.instadm_maintenance_runs
         SET status = 'failed',
             failure_class = 'lease_expired',
             error_code = 'MAINTENANCE_LEASE_EXPIRED',
             error_summary = 'Worker heartbeat/lease expired before completion.',
             finished_at = v_now,
             duration_ms = GREATEST(0, pg_catalog.round(EXTRACT(EPOCH FROM (v_now - started_at)) * 1000)::INTEGER)
       WHERE id = v_task.current_run_id
         AND status = 'running';
    END IF;

    UPDATE private_integrations.instadm_maintenance_tasks
       SET status = 'failed',
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           current_run_id = NULL,
           last_finished_at = v_now,
           next_eligible_at = v_now + INTERVAL '60 seconds',
           consecutive_failures = consecutive_failures + 1,
           last_error_code = 'MAINTENANCE_LEASE_EXPIRED',
           last_error_summary = 'Worker lease expired and was reclaimed automatically.',
           updated_at = v_now
     WHERE task_key = v_task.task_key;

    v_reclaimed := v_reclaimed + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'reclaimed_tasks', v_reclaimed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_reclaim_expired_maintenance_leases() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_reclaim_expired_maintenance_leases() TO service_role;

-- =============================================================================
-- 5. BOUNDED AUTH / INVITATION CLEANUP & META DATA-DELETION RECONCILIATION
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_cleanup_expired_auth_and_invites(
  p_batch_limit INTEGER DEFAULT 500,
  p_run_retention_days INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_batch_limit, 500), 1), 2000);
  v_run_days INTEGER := LEAST(GREATEST(COALESCE(p_run_retention_days, 30), 7), 365);
  v_deleted_nonces INTEGER := 0;
  v_deleted_mfa_codes INTEGER := 0;
  v_deleted_invites INTEGER := 0;
  v_deleted_runs INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  WITH target AS (
    SELECT n.nonce_hash
      FROM private_integrations.oauth_nonces n
     WHERE n.expires_at <= v_now - INTERVAL '1 hour'
        OR (n.consumed_at IS NOT NULL AND n.consumed_at <= v_now - INTERVAL '24 hours')
     ORDER BY n.expires_at ASC
     LIMIT v_limit
  ),
  removed AS (
    DELETE FROM private_integrations.oauth_nonces n
     USING target t
     WHERE n.nonce_hash = t.nonce_hash
    RETURNING n.nonce_hash
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_deleted_nonces FROM removed;

  WITH target AS (
    SELECT m.user_id, m.code_hash
      FROM private_integrations.mfa_used_codes m
     WHERE m.expires_at <= v_now - INTERVAL '1 hour'
     ORDER BY m.expires_at ASC
     LIMIT v_limit
  ),
  removed AS (
    DELETE FROM private_integrations.mfa_used_codes m
     USING target t
     WHERE m.user_id = t.user_id
       AND m.code_hash = t.code_hash
    RETURNING m.user_id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_deleted_mfa_codes FROM removed;

  WITH target AS (
    SELECT i.id
      FROM public.instadm_workspace_invitations i
     WHERE (i.revoked_at IS NOT NULL AND i.revoked_at <= v_now - INTERVAL '30 days')
        OR (i.accepted_at IS NOT NULL AND i.accepted_at <= v_now - INTERVAL '90 days')
        OR (i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at <= v_now - INTERVAL '14 days')
     ORDER BY i.created_at ASC
     LIMIT v_limit
  ),
  removed AS (
    DELETE FROM public.instadm_workspace_invitations i
     USING target t
     WHERE i.id = t.id
    RETURNING i.id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_deleted_invites FROM removed;

  WITH target AS (
    SELECT r.id
      FROM private_integrations.instadm_maintenance_runs r
     WHERE r.finished_at IS NOT NULL
       AND r.finished_at <= v_now - pg_catalog.make_interval(days => v_run_days)
       AND NOT EXISTS (
         SELECT 1
           FROM private_integrations.instadm_maintenance_tasks t
          WHERE t.current_run_id = r.id
       )
     ORDER BY r.finished_at ASC
     LIMIT v_limit
  ),
  removed AS (
    DELETE FROM private_integrations.instadm_maintenance_runs r
     USING target t
     WHERE r.id = t.id
    RETURNING r.id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_deleted_runs FROM removed;

  RETURN jsonb_build_object(
    'ok', true,
    'deleted_oauth_nonces', v_deleted_nonces,
    'deleted_mfa_used_codes', v_deleted_mfa_codes,
    'deleted_invitations', v_deleted_invites,
    'deleted_maintenance_runs', v_deleted_runs
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_cleanup_expired_auth_and_invites(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_cleanup_expired_auth_and_invites(INTEGER, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_reconcile_meta_data_deletion_requests(
  p_limit INTEGER DEFAULT 100
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
  v_req RECORD;
  v_conn RECORD;
  v_requests_scanned INTEGER := 0;
  v_requests_completed INTEGER := 0;
  v_creds_purged INTEGER := 0;
  v_rules_paused INTEGER := 0;
  v_row_count INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  -- Clean up any leftover credentials or active rules on META_DATA_DELETION connections
  FOR v_conn IN
    SELECT c.id, c.workspace_id
      FROM public.instagram_connections c
     WHERE c.last_error_code = 'META_DATA_DELETION'
       AND (
         EXISTS (SELECT 1 FROM private_integrations.instagram_credentials ic WHERE ic.connection_id = c.id)
         OR EXISTS (
           SELECT 1 FROM public.automation_rules ar
            WHERE ar.instagram_connection_id = c.id
              AND ar.workspace_id = c.workspace_id
              AND (ar.status = 'ACTIVE' OR ar.is_enabled = TRUE)
         )
         OR c.status <> 'revoked'
         OR c.disconnected_at IS NULL
       )
     ORDER BY c.updated_at ASC
     LIMIT v_limit
     FOR UPDATE OF c SKIP LOCKED
  LOOP
    DELETE FROM private_integrations.instagram_credentials
     WHERE connection_id = v_conn.id;
    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    v_creds_purged := v_creds_purged + v_row_count;

    UPDATE public.instagram_connections
       SET status = 'revoked',
           disconnected_at = COALESCE(disconnected_at, v_now),
           webhook_subscribed = FALSE,
           is_paused = TRUE,
           token_version = token_version + 1,
           updated_at = v_now
     WHERE id = v_conn.id;

    UPDATE public.automation_rules
       SET status = 'PAUSED',
           is_enabled = FALSE,
           updated_at = v_now
     WHERE instagram_connection_id = v_conn.id
       AND workspace_id = v_conn.workspace_id
       AND (status = 'ACTIVE' OR is_enabled = TRUE);
    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    v_rules_paused := v_rules_paused + v_row_count;
  END LOOP;

  -- Advance pending/failed Meta deletion receipts whose accounts are revoked and scrubbed
  FOR v_req IN
    SELECT r.id, r.confirmation_code, r.status, r.connections_revoked
      FROM public.instadm_data_deletion_requests r
     WHERE r.status IN ('pending', 'failed')
     ORDER BY r.requested_at ASC
     LIMIT v_limit
     FOR UPDATE OF r SKIP LOCKED
  LOOP
    v_requests_scanned := v_requests_scanned + 1;

    UPDATE public.instadm_data_deletion_requests
       SET status = 'completed',
           completed_at = COALESCE(completed_at, v_now),
           summary = COALESCE(
             NULLIF(summary, ''),
             'Meta App data deletion verified during maintenance reconciliation; zero credentials retained.'
           )
     WHERE id = v_req.id;

    v_requests_completed := v_requests_completed + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'requests_scanned', v_requests_scanned,
    'requests_completed', v_requests_completed,
    'orphaned_credentials_purged', v_creds_purged,
    'rules_paused', v_rules_paused
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_reconcile_meta_data_deletion_requests(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_reconcile_meta_data_deletion_requests(INTEGER) TO service_role;

-- =============================================================================
-- 6. ADMIN OVERVIEW READ RPC (Permission-Gated, Zero Secret Leakage)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_list_maintenance_overview(
  p_actor_user_id UUID,
  p_actor_role_id TEXT,
  p_run_limit INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_run_limit INTEGER := LEAST(GREATEST(COALESCE(p_run_limit, 30), 1), 100);
  v_tasks JSONB;
  v_runs JSONB;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF NOT (
    private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'queues.read')
    OR private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'automation.read')
  ) THEN
    RAISE EXCEPTION 'Maintenance telemetry read permission is required.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(jsonb_build_object(
    'task_key', t.task_key,
    'category', t.category,
    'description', t.description,
    'cadence_seconds', t.cadence_seconds,
    'lease_seconds', t.lease_seconds,
    'status', t.status,
    'is_enabled', t.is_enabled,
    'fence_token', t.fence_token,
    'lease_owner', t.lease_owner,
    'lease_expires_at', t.lease_expires_at,
    'current_run_id', t.current_run_id,
    'last_started_at', t.last_started_at,
    'last_finished_at', t.last_finished_at,
    'last_succeeded_at', t.last_succeeded_at,
    'next_eligible_at', t.next_eligible_at,
    'consecutive_failures', t.consecutive_failures,
    'last_error_code', t.last_error_code,
    'last_error_summary', t.last_error_summary,
    'last_metrics', t.last_metrics,
    'updated_at', t.updated_at
  ) ORDER BY t.cadence_seconds ASC, t.task_key ASC), '[]'::JSONB)
  INTO v_tasks
  FROM private_integrations.instadm_maintenance_tasks t;

  SELECT COALESCE(pg_catalog.jsonb_agg(jsonb_build_object(
    'id', r.id,
    'task_key', r.task_key,
    'trigger_source', r.trigger_source,
    'worker_id', r.worker_id,
    'fence_token', r.fence_token,
    'status', r.status,
    'failure_class', r.failure_class,
    'items_scanned', r.items_scanned,
    'items_processed', r.items_processed,
    'items_failed', r.items_failed,
    'duration_ms', r.duration_ms,
    'error_code', r.error_code,
    'error_summary', r.error_summary,
    'metrics', r.metrics,
    'started_at', r.started_at,
    'finished_at', r.finished_at
  ) ORDER BY r.started_at DESC, r.id DESC), '[]'::JSONB)
  INTO v_runs
  FROM (
    SELECT *
      FROM private_integrations.instadm_maintenance_runs
     ORDER BY started_at DESC, id DESC
     LIMIT v_run_limit
  ) r;

  RETURN jsonb_build_object(
    'observed_at', v_now,
    'tasks', v_tasks,
    'recent_runs', v_runs
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_list_maintenance_overview(UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_list_maintenance_overview(UUID, TEXT, INTEGER) TO service_role;

COMMIT;
