-- =============================================================================
-- BIOLIO INSTADM PHASE 5 — WEBHOOK INGESTION, TELEMETRY & QUEUE HARDENING
-- File: supabase/migrations/20261216090000_instadm_phase5_webhooks_and_queue_hardening.sql
--
-- Purpose & Scope (Forward-only on top of Phases 1-4):
--   1. Add structured webhook ingestion diagnostics columns to
--      `public.instadm_inbound_events`, `public.instadm_webhook_status`, and
--      `public.instagram_connections`.
--   2. Enforce column-level SELECT privilege hardening on
--      `public.instadm_inbound_events` so the `authenticated` client role can
--      never read raw `payload` JSONB directly.
--   3. Seed `feature.instagram_webhook_ingestion_enabled = false` separately from
--      `feature.instagram_automation_enabled = false` so Meta GET verification
--      and staged webhook ingestion controls remain cleanly decoupled from live
--      outbound dispatch.
--   4. Provide single-transaction atomic enqueue + dedup counter v2 RPC, fenced
--      lease renewal, status-synced claim/fail/reclaim/dead-letter-replay v2
--      RPCs, bounded retention cleanup, and workspace-scoped queue diagnostics.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. FEATURE FLAG DECOUPLING (INGESTION VS LIVE DISPATCH)
-- =============================================================================
INSERT INTO public.feature_flags (key, is_enabled, description)
VALUES (
  'feature.instagram_webhook_ingestion_enabled',
  false,
  'Controls whether POST /api/webhooks/instagram ingests verified live Instagram events into durable PostgreSQL queues. Outbound live automation remains separately paused.'
)
ON CONFLICT (key) DO NOTHING;

-- =============================================================================
-- 2. INBOUND EVENTS, WEBHOOK STATUS & CONNECTION DIAGNOSTIC COLUMNS
-- =============================================================================
ALTER TABLE public.instadm_inbound_events
  ADD COLUMN IF NOT EXISTS correlation_id TEXT NOT NULL DEFAULT pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''),
  ADD COLUMN IF NOT EXISTS duplicate_count INTEGER NOT NULL DEFAULT 0 CHECK (duplicate_count >= 0),
  ADD COLUMN IF NOT EXISTS last_duplicate_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ignore_reason TEXT,
  ADD COLUMN IF NOT EXISTS payload_summary JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_instadm_inbound_events_ws_status_received
  ON public.instadm_inbound_events (workspace_id, status, received_at DESC)
  WHERE workspace_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_instadm_inbound_events_retention
  ON public.instadm_inbound_events (retention_expires_at);

ALTER TABLE public.instadm_webhook_status
  ADD COLUMN IF NOT EXISTS last_rejected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_reject_reason TEXT,
  ADD COLUMN IF NOT EXISTS last_duplicate_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS total_received BIGINT NOT NULL DEFAULT 0 CHECK (total_received >= 0),
  ADD COLUMN IF NOT EXISTS total_enqueued BIGINT NOT NULL DEFAULT 0 CHECK (total_enqueued >= 0),
  ADD COLUMN IF NOT EXISTS total_duplicates BIGINT NOT NULL DEFAULT 0 CHECK (total_duplicates >= 0),
  ADD COLUMN IF NOT EXISTS total_ignored BIGINT NOT NULL DEFAULT 0 CHECK (total_ignored >= 0),
  ADD COLUMN IF NOT EXISTS total_rejected BIGINT NOT NULL DEFAULT 0 CHECK (total_rejected >= 0);

ALTER TABLE public.instagram_connections
  ADD COLUMN IF NOT EXISTS webhook_events_received BIGINT NOT NULL DEFAULT 0 CHECK (webhook_events_received >= 0),
  ADD COLUMN IF NOT EXISTS webhook_events_enqueued BIGINT NOT NULL DEFAULT 0 CHECK (webhook_events_enqueued >= 0),
  ADD COLUMN IF NOT EXISTS webhook_duplicates_suppressed BIGINT NOT NULL DEFAULT 0 CHECK (webhook_duplicates_suppressed >= 0),
  ADD COLUMN IF NOT EXISTS webhook_events_ignored BIGINT NOT NULL DEFAULT 0 CHECK (webhook_events_ignored >= 0),
  ADD COLUMN IF NOT EXISTS last_webhook_error TEXT,
  ADD COLUMN IF NOT EXISTS last_webhook_error_at TIMESTAMPTZ;

-- =============================================================================
-- 3. LEAST-PRIVILEGE COLUMN SELECT HARDENING (HIDE RAW PAYLOAD FROM BROWSER)
-- =============================================================================
REVOKE ALL PRIVILEGES ON TABLE public.instadm_inbound_events FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.instadm_inbound_events TO service_role;

GRANT SELECT (
  id,
  workspace_id,
  connection_id,
  channel_type,
  provider_mode,
  event_kind,
  external_account_id,
  external_event_id,
  dedup_key,
  correlation_id,
  signature_verified,
  status,
  duplicate_count,
  last_duplicate_at,
  ignore_reason,
  payload_summary,
  event_occurred_at,
  retention_expires_at,
  received_at,
  processed_at
) ON public.instadm_inbound_events TO authenticated;

GRANT SELECT (
  webhook_events_received,
  webhook_events_enqueued,
  webhook_duplicates_suppressed,
  webhook_events_ignored,
  last_webhook_error,
  last_webhook_error_at
) ON public.instagram_connections TO authenticated;

-- =============================================================================
-- 4. ATOMIC INGESTION V2 (SINGLE TRANSACTION EVENT + QUEUE + DEDUP COUNTERS)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_enqueue_inbound_event_v2(
  p_workspace_id UUID,
  p_connection_id UUID,
  p_channel_type TEXT,
  p_provider_mode TEXT,
  p_event_kind TEXT,
  p_external_account_id TEXT,
  p_external_event_id TEXT,
  p_dedup_key TEXT,
  p_payload JSONB,
  p_payload_summary JSONB DEFAULT '{}'::jsonb,
  p_signature_verified BOOLEAN DEFAULT FALSE,
  p_event_occurred_at TIMESTAMPTZ DEFAULT NULL,
  p_correlation_id TEXT DEFAULT NULL,
  p_enqueue_job BOOLEAN DEFAULT TRUE,
  p_ignore_reason TEXT DEFAULT NULL,
  p_max_attempts INTEGER DEFAULT 5,
  p_priority INTEGER DEFAULT 100
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_dedup TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_dedup_key, '')), '');
  v_corr_id TEXT := COALESCE(
    NULLIF(pg_catalog.btrim(COALESCE(p_correlation_id, '')), ''),
    pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '')
  );
  v_ext_acc TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_external_account_id, '')), '');
  v_ext_evt TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_external_event_id, '')), '');
  v_ignore TEXT := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_ignore_reason, '')), 120), '');
  v_max_attempts INTEGER := COALESCE(p_max_attempts, 5);
  v_priority INTEGER := LEAST(GREATEST(COALESCE(p_priority, 100), 1), 1000);
  v_conn RECORD;
  v_event_id UUID;
  v_job_id UUID;
  v_dup_count INTEGER := 0;
  v_event_status TEXT;
  v_out_corr_id TEXT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF v_dedup IS NULL THEN
    RAISE EXCEPTION 'dedup_key is required.' USING ERRCODE = '22023';
  END IF;
  IF p_channel_type NOT IN ('instagram', 'tiktok') THEN
    RAISE EXCEPTION 'Invalid channel_type: %', p_channel_type USING ERRCODE = '22023';
  END IF;
  IF p_provider_mode NOT IN ('live', 'sandbox') THEN
    RAISE EXCEPTION 'Invalid provider_mode: %', p_provider_mode USING ERRCODE = '22023';
  END IF;
  IF p_event_kind NOT IN ('comment', 'message', 'story_reply', 'postback') THEN
    RAISE EXCEPTION 'Invalid event_kind: %', p_event_kind USING ERRCODE = '22023';
  END IF;
  IF p_provider_mode = 'live' AND p_signature_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'LIVE_SIGNATURE_REQUIRED: Unverified live webhooks cannot be recorded.' USING ERRCODE = '42501';
  END IF;
  IF v_max_attempts < 1 OR v_max_attempts > 20 THEN
    RAISE EXCEPTION 'max_attempts must be between 1 and 20.' USING ERRCODE = '22023';
  END IF;

  IF p_enqueue_job IS TRUE THEN
    IF p_workspace_id IS NULL OR p_connection_id IS NULL THEN
      RAISE EXCEPTION 'workspace_id and connection_id are required to enqueue inbound jobs.' USING ERRCODE = '22023';
    END IF;

    SELECT
      ic.id,
      ic.workspace_id,
      ic.channel_type,
      ic.provider_mode,
      ic.status,
      ic.is_paused,
      ic.disconnected_at,
      w.status AS workspace_status,
      w.instadm_paused
      INTO v_conn
      FROM public.instagram_connections ic
      JOIN public.workspaces w ON w.id = ic.workspace_id
     WHERE ic.id = p_connection_id
       AND ic.workspace_id = p_workspace_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'TARGET_CONNECTION_NOT_FOUND: Connection does not belong to workspace.' USING ERRCODE = '22023';
    END IF;
    IF v_conn.channel_type <> p_channel_type OR v_conn.provider_mode <> p_provider_mode THEN
      RAISE EXCEPTION 'CONNECTION_MODE_MISMATCH: Mode or channel mismatch for inbound enqueue.' USING ERRCODE = '42501';
    END IF;
    IF v_conn.disconnected_at IS NOT NULL OR v_conn.status <> 'connected' OR v_conn.is_paused THEN
      RAISE EXCEPTION 'CONNECTION_INACTIVE: Connection is paused or disconnected.' USING ERRCODE = 'P0001';
    END IF;
    IF v_conn.workspace_status NOT IN ('active', 'past_due') OR COALESCE(v_conn.instadm_paused, FALSE) THEN
      RAISE EXCEPTION 'WORKSPACE_INACTIVE: Workspace is suspended or paused.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  INSERT INTO public.instadm_inbound_events (
    workspace_id,
    connection_id,
    channel_type,
    provider_mode,
    event_kind,
    external_account_id,
    external_event_id,
    dedup_key,
    correlation_id,
    signature_verified,
    status,
    ignore_reason,
    payload,
    payload_summary,
    event_occurred_at,
    retention_expires_at,
    received_at,
    processed_at
  )
  VALUES (
    p_workspace_id,
    p_connection_id,
    p_channel_type,
    p_provider_mode,
    p_event_kind,
    v_ext_acc,
    v_ext_evt,
    v_dedup,
    v_corr_id,
    p_signature_verified,
    CASE WHEN p_enqueue_job THEN 'queued' ELSE 'ignored' END,
    CASE WHEN p_enqueue_job THEN NULL ELSE v_ignore END,
    CASE WHEN p_workspace_id IS NULL THEN '{}'::jsonb ELSE COALESCE(p_payload, '{}'::jsonb) END,
    COALESCE(p_payload_summary, '{}'::jsonb),
    p_event_occurred_at,
    v_now + INTERVAL '30 days',
    v_now,
    CASE WHEN p_enqueue_job THEN NULL ELSE v_now END
  )
  ON CONFLICT (dedup_key) DO UPDATE SET
    duplicate_count = public.instadm_inbound_events.duplicate_count + 1,
    last_duplicate_at = v_now
  RETURNING id, duplicate_count, status, correlation_id
    INTO v_event_id, v_dup_count, v_event_status, v_out_corr_id;

  IF v_dup_count > 0 THEN
    IF p_connection_id IS NOT NULL THEN
      UPDATE public.instagram_connections
         SET webhook_duplicates_suppressed = webhook_duplicates_suppressed + 1,
             updated_at = v_now
       WHERE id = p_connection_id;
    END IF;

    INSERT INTO public.instadm_webhook_status (
      channel_type, last_duplicate_at, total_duplicates, updated_at
    ) VALUES (
      p_channel_type, v_now, 1, v_now
    )
    ON CONFLICT (channel_type) DO UPDATE SET
      last_duplicate_at = v_now,
      total_duplicates = public.instadm_webhook_status.total_duplicates + 1,
      updated_at = v_now;

    RETURN jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'enqueued', false,
      'inbound_event_id', v_event_id,
      'job_id', NULL,
      'status', v_event_status,
      'duplicate_count', v_dup_count,
      'correlation_id', v_out_corr_id
    );
  END IF;

  IF p_enqueue_job IS TRUE THEN
    INSERT INTO private_integrations.instadm_inbound_queue (
      inbound_event_id,
      workspace_id,
      connection_id,
      idempotency_key,
      status,
      priority,
      max_attempts,
      available_at
    )
    VALUES (
      v_event_id,
      p_workspace_id,
      p_connection_id,
      v_dedup,
      'ready',
      v_priority,
      v_max_attempts,
      v_now
    )
    RETURNING id INTO v_job_id;

    UPDATE public.instagram_connections
       SET webhook_events_received = webhook_events_received + 1,
           webhook_events_enqueued = webhook_events_enqueued + 1,
           last_webhook_received_at = GREATEST(COALESCE(last_webhook_received_at, v_now), v_now),
           updated_at = v_now
     WHERE id = p_connection_id;

    INSERT INTO public.instadm_webhook_status (
      channel_type, last_event_at, total_received, total_enqueued, updated_at
    ) VALUES (
      p_channel_type, v_now, 1, 1, v_now
    )
    ON CONFLICT (channel_type) DO UPDATE SET
      last_event_at = v_now,
      total_received = public.instadm_webhook_status.total_received + 1,
      total_enqueued = public.instadm_webhook_status.total_enqueued + 1,
      updated_at = v_now;

    RETURN jsonb_build_object(
      'ok', true,
      'duplicate', false,
      'enqueued', true,
      'inbound_event_id', v_event_id,
      'job_id', v_job_id,
      'status', 'queued',
      'duplicate_count', 0,
      'correlation_id', v_out_corr_id
    );
  END IF;

  IF p_connection_id IS NOT NULL THEN
    UPDATE public.instagram_connections
       SET webhook_events_received = webhook_events_received + 1,
           webhook_events_ignored = webhook_events_ignored + 1,
           last_webhook_received_at = GREATEST(COALESCE(last_webhook_received_at, v_now), v_now),
           updated_at = v_now
     WHERE id = p_connection_id;
  END IF;

  INSERT INTO public.instadm_webhook_status (
    channel_type, last_event_at, total_received, total_ignored, updated_at
  ) VALUES (
    p_channel_type, v_now, 1, 1, v_now
  )
  ON CONFLICT (channel_type) DO UPDATE SET
    last_event_at = v_now,
    total_received = public.instadm_webhook_status.total_received + 1,
    total_ignored = public.instadm_webhook_status.total_ignored + 1,
    updated_at = v_now;

  RETURN jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'enqueued', false,
    'inbound_event_id', v_event_id,
    'job_id', NULL,
    'status', 'ignored',
    'duplicate_count', 0,
    'correlation_id', v_out_corr_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_enqueue_inbound_event_v2(
  UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, BOOLEAN, TIMESTAMPTZ, TEXT, BOOLEAN, TEXT, INTEGER, INTEGER
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_enqueue_inbound_event_v2(
  UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, BOOLEAN, TIMESTAMPTZ, TEXT, BOOLEAN, TEXT, INTEGER, INTEGER
) TO service_role;

-- =============================================================================
-- 5. QUEUE CLAIM / RENEW / COMPLETE / FAIL / RECLAIM / REPLAY V2 RPCs
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_claim_inbound_jobs_v2(
  p_worker_id TEXT,
  p_batch_size INTEGER DEFAULT 10,
  p_lease_seconds INTEGER DEFAULT 60,
  p_hostname TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  inbound_event_id UUID,
  workspace_id UUID,
  connection_id UUID,
  idempotency_key TEXT,
  status TEXT,
  priority INTEGER,
  attempt_count INTEGER,
  max_attempts INTEGER,
  lease_owner TEXT,
  lease_token UUID,
  fence_token BIGINT,
  lease_expires_at TIMESTAMPTZ,
  last_error_code TEXT,
  created_at TIMESTAMPTZ,
  channel_type TEXT,
  provider_mode TEXT,
  event_kind TEXT,
  external_account_id TEXT,
  external_event_id TEXT,
  dedup_key TEXT,
  correlation_id TEXT,
  signature_verified BOOLEAN,
  payload JSONB,
  payload_summary JSONB,
  event_occurred_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_worker TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_worker_id, '')), '');
  v_batch INTEGER := LEAST(GREATEST(COALESCE(p_batch_size, 10), 1), 50);
  v_lease_secs INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 10), 600);
  v_lease_until TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_lease_secs::double precision);
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'worker_id is required.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO private_integrations.instadm_worker_leases (
    worker_id, queue_name, hostname, lease_expires_at, last_heartbeat_at
  ) VALUES (
    v_worker, 'inbound', NULLIF(pg_catalog.btrim(COALESCE(p_hostname, '')), ''), v_lease_until, v_now
  )
  ON CONFLICT (worker_id, queue_name) DO UPDATE SET
    hostname = COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_hostname, '')), ''), private_integrations.instadm_worker_leases.hostname),
    lease_expires_at = v_lease_until,
    last_heartbeat_at = v_now;

  RETURN QUERY
  WITH candidate AS (
    SELECT q.id
      FROM private_integrations.instadm_inbound_queue q
     WHERE (
       (q.status IN ('ready', 'delayed') AND q.available_at <= v_now)
       OR (q.status = 'leased' AND q.lease_expires_at <= v_now)
     )
       AND q.attempt_count < q.max_attempts
     ORDER BY q.priority ASC, q.available_at ASC, q.created_at ASC
     LIMIT v_batch
     FOR UPDATE SKIP LOCKED
  ),
  claimed AS (
    UPDATE private_integrations.instadm_inbound_queue q
       SET status = 'leased',
           attempt_count = q.attempt_count + 1,
           lease_owner = v_worker,
           lease_token = pg_catalog.gen_random_uuid(),
           fence_token = q.fence_token + 1,
           lease_expires_at = v_lease_until,
           updated_at = v_now
      FROM candidate c
     WHERE q.id = c.id
     RETURNING q.*
  ),
  mark_processing AS (
    UPDATE public.instadm_inbound_events e
       SET status = 'processing'
      FROM claimed cl
     WHERE e.id = cl.inbound_event_id
       AND e.status IN ('received', 'queued', 'processing')
     RETURNING e.id
  )
  SELECT
    cl.id,
    cl.inbound_event_id,
    cl.workspace_id,
    cl.connection_id,
    cl.idempotency_key,
    cl.status,
    cl.priority,
    cl.attempt_count,
    cl.max_attempts,
    cl.lease_owner,
    cl.lease_token,
    cl.fence_token,
    cl.lease_expires_at,
    cl.last_error_code,
    cl.created_at,
    e.channel_type,
    e.provider_mode,
    e.event_kind,
    e.external_account_id,
    e.external_event_id,
    e.dedup_key,
    e.correlation_id,
    e.signature_verified,
    e.payload,
    e.payload_summary,
    e.event_occurred_at,
    e.received_at
  FROM claimed cl
  JOIN public.instadm_inbound_events e ON e.id = cl.inbound_event_id
  LEFT JOIN mark_processing mp ON mp.id = e.id
  ORDER BY cl.priority ASC, cl.created_at ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_claim_inbound_jobs_v2(TEXT, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_claim_inbound_jobs_v2(TEXT, INTEGER, INTEGER, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_renew_inbound_lease(
  p_job_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_extend_seconds INTEGER DEFAULT 60
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_extend_secs INTEGER := LEAST(GREATEST(COALESCE(p_extend_seconds, 60), 10), 600);
  v_until TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_extend_secs::double precision);
  v_row private_integrations.instadm_inbound_queue%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.instadm_inbound_queue
   WHERE id = p_job_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JOB_NOT_FOUND');
  END IF;

  IF v_row.status <> 'leased'
     OR v_row.lease_owner IS DISTINCT FROM p_worker_id
     OR v_row.lease_token IS DISTINCT FROM p_lease_token
     OR v_row.fence_token IS DISTINCT FROM p_fence_token THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'LEASE_FENCE_LOST',
      'current_status', v_row.status,
      'current_fence_token', v_row.fence_token
    );
  END IF;

  IF v_row.lease_expires_at IS NULL OR v_row.lease_expires_at <= v_now THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'LEASE_EXPIRED',
      'lease_expires_at', v_row.lease_expires_at
    );
  END IF;

  UPDATE private_integrations.instadm_inbound_queue
     SET lease_expires_at = v_until,
         updated_at = v_now
   WHERE id = p_job_id;

  UPDATE private_integrations.instadm_worker_leases
     SET lease_expires_at = v_until,
         last_heartbeat_at = v_now
   WHERE worker_id = p_worker_id
     AND queue_name = 'inbound';

  RETURN jsonb_build_object(
    'ok', true,
    'job_id', p_job_id,
    'fence_token', v_row.fence_token,
    'lease_expires_at', v_until
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_renew_inbound_lease(UUID, TEXT, UUID, BIGINT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_renew_inbound_lease(UUID, TEXT, UUID, BIGINT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_complete_inbound_job_v2(
  p_job_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_event_status TEXT DEFAULT 'processed',
  p_ignore_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.instadm_inbound_queue%ROWTYPE;
  v_next_status TEXT := CASE WHEN p_event_status = 'ignored' THEN 'ignored' ELSE 'processed' END;
  v_ignore TEXT := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_ignore_reason, '')), 120), '');
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.instadm_inbound_queue
   WHERE id = p_job_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JOB_NOT_FOUND');
  END IF;

  IF v_row.status <> 'leased'
     OR v_row.lease_owner IS DISTINCT FROM p_worker_id
     OR v_row.lease_token IS DISTINCT FROM p_lease_token
     OR v_row.fence_token IS DISTINCT FROM p_fence_token THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'LEASE_FENCE_LOST',
      'current_status', v_row.status,
      'current_fence_token', v_row.fence_token
    );
  END IF;

  UPDATE private_integrations.instadm_inbound_queue
     SET status = 'completed',
         lease_owner = NULL,
         lease_token = NULL,
         lease_expires_at = NULL,
         last_error_code = NULL,
         last_error_message = NULL,
         completed_at = v_now,
         updated_at = v_now
   WHERE id = p_job_id;

  UPDATE public.instadm_inbound_events
     SET status = v_next_status,
         ignore_reason = CASE WHEN v_next_status = 'ignored' THEN COALESCE(v_ignore, ignore_reason) ELSE NULL END,
         processed_at = v_now
   WHERE id = v_row.inbound_event_id;

  RETURN jsonb_build_object(
    'ok', true,
    'job_id', p_job_id,
    'inbound_event_id', v_row.inbound_event_id,
    'event_status', v_next_status,
    'completed_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_complete_inbound_job_v2(UUID, TEXT, UUID, BIGINT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_complete_inbound_job_v2(UUID, TEXT, UUID, BIGINT, TEXT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_fail_inbound_job_v2(
  p_job_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_error_code TEXT,
  p_error_message TEXT,
  p_retryable BOOLEAN DEFAULT TRUE,
  p_backoff_seconds INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.instadm_inbound_queue%ROWTYPE;
  v_backoff INTEGER := LEAST(GREATEST(COALESCE(p_backoff_seconds, 30), 1), 86400);
  v_is_dead BOOLEAN;
  v_next_queue_status TEXT;
  v_next_available TIMESTAMPTZ;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.instadm_inbound_queue
   WHERE id = p_job_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JOB_NOT_FOUND');
  END IF;

  IF v_row.status <> 'leased'
     OR v_row.lease_owner IS DISTINCT FROM p_worker_id
     OR v_row.lease_token IS DISTINCT FROM p_lease_token
     OR v_row.fence_token IS DISTINCT FROM p_fence_token THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'LEASE_FENCE_LOST',
      'current_status', v_row.status,
      'current_fence_token', v_row.fence_token
    );
  END IF;

  v_is_dead := (p_retryable IS NOT TRUE) OR (v_row.attempt_count >= v_row.max_attempts);
  v_next_queue_status := CASE WHEN v_is_dead THEN 'dead_letter' ELSE 'delayed' END;
  v_next_available := CASE WHEN v_is_dead THEN v_row.available_at ELSE v_now + pg_catalog.make_interval(secs => v_backoff::double precision) END;

  UPDATE private_integrations.instadm_inbound_queue
     SET status = v_next_queue_status,
         available_at = v_next_available,
         lease_owner = NULL,
         lease_token = NULL,
         lease_expires_at = NULL,
         last_error_code = pg_catalog.left(COALESCE(NULLIF(pg_catalog.btrim(p_error_code), ''), 'INBOUND_FAILED'), 80),
         last_error_message = pg_catalog.left(COALESCE(p_error_message, 'Inbound worker error'), 500),
         dead_lettered_at = CASE WHEN v_is_dead THEN v_now ELSE NULL END,
         updated_at = v_now
   WHERE id = p_job_id;

  UPDATE public.instadm_inbound_events
     SET status = CASE WHEN v_is_dead THEN 'failed' ELSE 'queued' END,
         processed_at = CASE WHEN v_is_dead THEN v_now ELSE NULL END
   WHERE id = v_row.inbound_event_id;

  RETURN jsonb_build_object(
    'ok', true,
    'status', v_next_queue_status,
    'dead_lettered', v_is_dead,
    'attempt_count', v_row.attempt_count,
    'max_attempts', v_row.max_attempts,
    'next_available_at', v_next_available
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_fail_inbound_job_v2(UUID, TEXT, UUID, BIGINT, TEXT, TEXT, BOOLEAN, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_fail_inbound_job_v2(UUID, TEXT, UUID, BIGINT, TEXT, TEXT, BOOLEAN, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_reclaim_expired_leases_v2()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_in_dead INTEGER := 0;
  v_in_retry INTEGER := 0;
  v_out_dead INTEGER := 0;
  v_out_retry INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  WITH dead_in AS (
    UPDATE private_integrations.instadm_inbound_queue q
       SET status = 'dead_letter',
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           dead_lettered_at = v_now,
           last_error_code = COALESCE(q.last_error_code, 'LEASE_EXPIRED_MAX_ATTEMPTS'),
           last_error_message = COALESCE(q.last_error_message, 'Worker lease expired at maximum retry attempts.'),
           updated_at = v_now
     WHERE q.status = 'leased'
       AND q.lease_expires_at <= v_now
       AND q.attempt_count >= q.max_attempts
     RETURNING q.inbound_event_id
  ),
  mark_failed AS (
    UPDATE public.instadm_inbound_events e
       SET status = 'failed',
           processed_at = v_now
      FROM dead_in d
     WHERE e.id = d.inbound_event_id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_in_dead FROM dead_in;

  WITH retry_in AS (
    UPDATE private_integrations.instadm_inbound_queue q
       SET status = 'delayed',
           available_at = v_now + INTERVAL '5 seconds',
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           last_error_code = COALESCE(q.last_error_code, 'LEASE_EXPIRED_RECLAIMED'),
           updated_at = v_now
     WHERE q.status = 'leased'
       AND q.lease_expires_at <= v_now
       AND q.attempt_count < q.max_attempts
     RETURNING q.inbound_event_id
  ),
  mark_queued AS (
    UPDATE public.instadm_inbound_events e
       SET status = 'queued',
           processed_at = NULL
      FROM retry_in r
     WHERE e.id = r.inbound_event_id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_in_retry FROM retry_in;

  WITH dead_out AS (
    UPDATE private_integrations.instadm_outbound_queue q
       SET status = 'dead_letter',
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           dead_lettered_at = v_now,
           last_error_code = COALESCE(q.last_error_code, 'LEASE_EXPIRED_MAX_ATTEMPTS'),
           last_error_message = COALESCE(q.last_error_message, 'Outbound worker lease expired at maximum attempts.'),
           updated_at = v_now
     WHERE q.status = 'leased'
       AND q.lease_expires_at <= v_now
       AND q.attempt_count >= q.max_attempts
     RETURNING q.delivery_id
  ),
  mark_out_failed AS (
    UPDATE public.instadm_deliveries d
       SET status = 'FAILED',
           failed_at = v_now
      FROM dead_out do_rows
     WHERE d.id = do_rows.delivery_id
       AND d.status IN ('PENDING', 'QUEUED', 'SENDING')
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_out_dead FROM dead_out;

  WITH retry_out AS (
    UPDATE private_integrations.instadm_outbound_queue q
       SET status = 'delayed',
           available_at = v_now + INTERVAL '5 seconds',
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           last_error_code = COALESCE(q.last_error_code, 'LEASE_EXPIRED_RECLAIMED'),
           updated_at = v_now
     WHERE q.status = 'leased'
       AND q.lease_expires_at <= v_now
       AND q.attempt_count < q.max_attempts
     RETURNING q.delivery_id
  ),
  mark_out_queued AS (
    UPDATE public.instadm_deliveries d
       SET status = 'QUEUED'
      FROM retry_out ro
     WHERE d.id = ro.delivery_id
       AND d.status = 'SENDING'
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_out_retry FROM retry_out;

  RETURN jsonb_build_object(
    'ok', true,
    'reclaimed_inbound', v_in_dead + v_in_retry,
    'requeued_inbound', v_in_retry,
    'dead_lettered_inbound', v_in_dead,
    'reclaimed_outbound', v_out_dead + v_out_retry,
    'requeued_outbound', v_out_retry,
    'dead_lettered_outbound', v_out_dead
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_reclaim_expired_leases_v2() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_reclaim_expired_leases_v2() TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_replay_dead_letter_jobs_v2(
  p_queue TEXT,
  p_job_ids UUID[] DEFAULT NULL,
  p_max_jobs INTEGER DEFAULT 25
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_max_jobs, 25), 1), 100);
  v_replayed INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_queue NOT IN ('inbound', 'outbound') THEN
    RAISE EXCEPTION 'p_queue must be inbound or outbound.' USING ERRCODE = '22023';
  END IF;

  IF p_queue = 'inbound' THEN
    WITH picked AS (
      SELECT id
        FROM private_integrations.instadm_inbound_queue
       WHERE status = 'dead_letter'
         AND (p_job_ids IS NULL OR id = ANY(p_job_ids))
       ORDER BY dead_lettered_at ASC NULLS FIRST, created_at ASC
       LIMIT v_limit
       FOR UPDATE SKIP LOCKED
    ),
    updated AS (
      UPDATE private_integrations.instadm_inbound_queue q
         SET status = 'ready',
             attempt_count = 0,
             available_at = v_now,
             lease_owner = NULL,
             lease_token = NULL,
             lease_expires_at = NULL,
             dead_lettered_at = NULL,
             last_error_code = NULL,
             last_error_message = NULL,
             updated_at = v_now
        FROM picked p
       WHERE q.id = p.id
       RETURNING q.inbound_event_id
    ),
    reset_events AS (
      UPDATE public.instadm_inbound_events e
         SET status = 'queued',
             processed_at = NULL
        FROM updated u
       WHERE e.id = u.inbound_event_id
    )
    SELECT pg_catalog.count(*)::INTEGER INTO v_replayed FROM updated;
  ELSE
    WITH picked AS (
      SELECT id
        FROM private_integrations.instadm_outbound_queue
       WHERE status = 'dead_letter'
         AND (p_job_ids IS NULL OR id = ANY(p_job_ids))
       ORDER BY dead_lettered_at ASC NULLS FIRST, created_at ASC
       LIMIT v_limit
       FOR UPDATE SKIP LOCKED
    ),
    updated AS (
      UPDATE private_integrations.instadm_outbound_queue q
         SET status = 'ready',
             attempt_count = 0,
             available_at = v_now,
             lease_owner = NULL,
             lease_token = NULL,
             lease_expires_at = NULL,
             dead_lettered_at = NULL,
             last_error_code = NULL,
             last_error_message = NULL,
             updated_at = v_now
        FROM picked p
       WHERE q.id = p.id
       RETURNING q.delivery_id
    ),
    reset_deliveries AS (
      UPDATE public.instadm_deliveries d
         SET status = 'QUEUED',
             failed_at = NULL
        FROM updated u
       WHERE d.id = u.delivery_id
         AND d.status = 'FAILED'
    )
    SELECT pg_catalog.count(*)::INTEGER INTO v_replayed FROM updated;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'queue', p_queue,
    'replayed', v_replayed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_replay_dead_letter_jobs_v2(TEXT, UUID[], INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_replay_dead_letter_jobs_v2(TEXT, UUID[], INTEGER) TO service_role;

-- =============================================================================
-- 6. WEBHOOK TELEMETRY V2, WORKSPACE QUEUE DIAGNOSTICS & RETENTION CLEANUP
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_record_webhook_status_v2(
  p_channel_type TEXT DEFAULT 'instagram',
  p_mark_verified BOOLEAN DEFAULT FALSE,
  p_mark_event BOOLEAN DEFAULT FALSE,
  p_mark_rejected BOOLEAN DEFAULT FALSE,
  p_reject_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_reason TEXT := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_reject_reason, '')), 120), '');
  v_row public.instadm_webhook_status%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_channel_type NOT IN ('instagram', 'tiktok') THEN
    RAISE EXCEPTION 'Invalid channel_type: %', p_channel_type USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.instadm_webhook_status (
    channel_type,
    verified_at,
    last_event_at,
    last_rejected_at,
    last_reject_reason,
    total_rejected,
    updated_at
  )
  VALUES (
    p_channel_type,
    CASE WHEN p_mark_verified THEN v_now ELSE NULL END,
    CASE WHEN p_mark_event THEN v_now ELSE NULL END,
    CASE WHEN p_mark_rejected THEN v_now ELSE NULL END,
    CASE WHEN p_mark_rejected THEN v_reason ELSE NULL END,
    CASE WHEN p_mark_rejected THEN 1 ELSE 0 END,
    v_now
  )
  ON CONFLICT (channel_type) DO UPDATE SET
    verified_at = CASE WHEN p_mark_verified THEN v_now ELSE public.instadm_webhook_status.verified_at END,
    last_event_at = CASE WHEN p_mark_event THEN v_now ELSE public.instadm_webhook_status.last_event_at END,
    last_rejected_at = CASE WHEN p_mark_rejected THEN v_now ELSE public.instadm_webhook_status.last_rejected_at END,
    last_reject_reason = CASE WHEN p_mark_rejected THEN v_reason ELSE public.instadm_webhook_status.last_reject_reason END,
    total_rejected = public.instadm_webhook_status.total_rejected + CASE WHEN p_mark_rejected THEN 1 ELSE 0 END,
    updated_at = v_now
  RETURNING * INTO v_row;

  RETURN pg_catalog.to_jsonb(v_row);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_record_webhook_status_v2(TEXT, BOOLEAN, BOOLEAN, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_record_webhook_status_v2(TEXT, BOOLEAN, BOOLEAN, BOOLEAN, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_get_workspace_queue_summary(
  p_workspace_id UUID,
  p_provider_mode TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_mode TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_provider_mode, '')), '');
  v_in_counts RECORD;
  v_out_counts RECORD;
  v_failures JSONB;
  v_workers RECORD;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_workspace_id IS NULL THEN
    RAISE EXCEPTION 'p_workspace_id is required.' USING ERRCODE = '22023';
  END IF;

  IF v_mode IS NOT NULL AND v_mode NOT IN ('live', 'sandbox') THEN
    RAISE EXCEPTION 'Invalid p_provider_mode: %', v_mode USING ERRCODE = '22023';
  END IF;

  SELECT
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'ready'), 0)::BIGINT AS ready_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'delayed'), 0)::BIGINT AS delayed_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'leased'), 0)::BIGINT AS leased_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'completed'), 0)::BIGINT AS completed_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'dead_letter'), 0)::BIGINT AS dead_letter_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'paused'), 0)::BIGINT AS paused_count,
    MIN(q.created_at) FILTER (WHERE q.status IN ('ready', 'delayed', 'leased')) AS oldest_pending_at
    INTO v_in_counts
    FROM private_integrations.instadm_inbound_queue q
    JOIN public.instadm_inbound_events e ON e.id = q.inbound_event_id
   WHERE q.workspace_id = p_workspace_id
     AND (v_mode IS NULL OR e.provider_mode = v_mode);

  SELECT
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'ready'), 0)::BIGINT AS ready_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'delayed'), 0)::BIGINT AS delayed_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'leased'), 0)::BIGINT AS leased_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'sent'), 0)::BIGINT AS sent_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'dead_letter'), 0)::BIGINT AS dead_letter_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'outcome_unknown'), 0)::BIGINT AS outcome_unknown_count
    INTO v_out_counts
    FROM private_integrations.instadm_outbound_queue q
    LEFT JOIN public.instagram_connections c ON c.id = q.connection_id
   WHERE q.workspace_id = p_workspace_id
     AND (v_mode IS NULL OR c.provider_mode = v_mode);

  SELECT COALESCE(
    pg_catalog.jsonb_agg(f),
    '[]'::jsonb
  ) INTO v_failures
  FROM (
    SELECT
      q.id AS job_id,
      q.inbound_event_id,
      q.connection_id,
      e.event_kind,
      e.provider_mode,
      e.correlation_id,
      q.status,
      q.attempt_count,
      q.max_attempts,
      q.last_error_code,
      q.available_at,
      q.dead_lettered_at,
      q.updated_at
    FROM private_integrations.instadm_inbound_queue q
    JOIN public.instadm_inbound_events e ON e.id = q.inbound_event_id
    WHERE q.workspace_id = p_workspace_id
      AND (v_mode IS NULL OR e.provider_mode = v_mode)
      AND (q.status = 'dead_letter' OR (q.status = 'delayed' AND q.last_error_code IS NOT NULL))
    ORDER BY q.updated_at DESC
    LIMIT 10
  ) f;

  SELECT
    COALESCE(pg_catalog.count(*) FILTER (WHERE wl.queue_name = 'inbound' AND wl.lease_expires_at > v_now), 0)::INTEGER AS active_inbound_workers,
    MAX(wl.last_heartbeat_at) FILTER (WHERE wl.queue_name = 'inbound') AS last_inbound_heartbeat_at
    INTO v_workers
    FROM private_integrations.instadm_worker_leases wl;

  RETURN jsonb_build_object(
    'workspace_id', p_workspace_id,
    'provider_mode', COALESCE(v_mode, 'all'),
    'inbound_queue', jsonb_build_object(
      'ready', v_in_counts.ready_count,
      'delayed', v_in_counts.delayed_count,
      'leased', v_in_counts.leased_count,
      'completed', v_in_counts.completed_count,
      'dead_letter', v_in_counts.dead_letter_count,
      'paused', v_in_counts.paused_count,
      'pending_total', v_in_counts.ready_count + v_in_counts.delayed_count + v_in_counts.leased_count,
      'oldest_pending_at', v_in_counts.oldest_pending_at
    ),
    'outbound_queue', jsonb_build_object(
      'ready', v_out_counts.ready_count,
      'delayed', v_out_counts.delayed_count,
      'leased', v_out_counts.leased_count,
      'sent', v_out_counts.sent_count,
      'dead_letter', v_out_counts.dead_letter_count,
      'outcome_unknown', v_out_counts.outcome_unknown_count
    ),
    'recent_inbound_failures', v_failures,
    'workers', jsonb_build_object(
      'active_inbound_workers', v_workers.active_inbound_workers,
      'last_inbound_heartbeat_at', v_workers.last_inbound_heartbeat_at
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_workspace_queue_summary(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_workspace_queue_summary(UUID, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_purge_expired_inbound_events(
  p_batch_limit INTEGER DEFAULT 500
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_batch_limit, 500), 1), 2000);
  v_deleted INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  WITH target AS (
    SELECT e.id
      FROM public.instadm_inbound_events e
     WHERE e.retention_expires_at <= v_now
       AND NOT EXISTS (
         SELECT 1
           FROM private_integrations.instadm_inbound_queue q
          WHERE q.inbound_event_id = e.id
            AND q.status = 'leased'
       )
     ORDER BY e.retention_expires_at ASC
     LIMIT v_limit
  ),
  removed AS (
    DELETE FROM public.instadm_inbound_events e
     USING target t
     WHERE e.id = t.id
     RETURNING e.id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_deleted FROM removed;

  RETURN jsonb_build_object(
    'ok', true,
    'deleted_events', v_deleted
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_purge_expired_inbound_events(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_purge_expired_inbound_events(INTEGER) TO service_role;

COMMIT;
