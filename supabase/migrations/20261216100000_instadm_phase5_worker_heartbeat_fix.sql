-- =============================================================================
-- BIOLIO INSTADM PHASE 5 — FORWARD-ONLY HEARTBEAT & QUEUE DELEGATION FIX
-- File: supabase/migrations/20261216100000_instadm_phase5_worker_heartbeat_fix.sql
--
-- Fixes ON CONFLICT (worker_id, queue_name) mismatch in `instadm_claim_inbound_jobs_v2`
-- and `instadm_renew_inbound_lease` by delegating worker heartbeat updates directly to
-- `public.instadm_worker_heartbeat`, and delegates outbound reclaim/replay branches to
-- verified Phase 2 RPCs with zero duplicate outbound SQL.
-- =============================================================================

BEGIN;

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

  PERFORM public.instadm_worker_heartbeat(
    v_worker,
    'inbound',
    v_lease_secs,
    NULLIF(pg_catalog.btrim(COALESCE(p_hostname, '')), '')
  );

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

  PERFORM public.instadm_worker_heartbeat(
    p_worker_id,
    'inbound',
    v_extend_secs,
    NULL
  );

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
  v_phase2 JSONB;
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

  v_phase2 := public.instadm_reclaim_expired_leases();

  RETURN jsonb_build_object(
    'ok', true,
    'reclaimed_inbound', v_in_dead + v_in_retry,
    'requeued_inbound', v_in_retry,
    'dead_lettered_inbound', v_in_dead,
    'reclaimed_outbound', COALESCE((v_phase2->>'reclaimed_outbound')::INTEGER, 0)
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

  IF p_queue = 'outbound' THEN
    RETURN public.instadm_replay_dead_letter_jobs('outbound', p_job_ids, v_limit);
  END IF;

  IF p_queue <> 'inbound' THEN
    RAISE EXCEPTION 'p_queue must be inbound or outbound.' USING ERRCODE = '22023';
  END IF;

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

  RETURN jsonb_build_object(
    'ok', true,
    'queue', 'inbound',
    'replayed', v_replayed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_replay_dead_letter_jobs_v2(TEXT, UUID[], INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_replay_dead_letter_jobs_v2(TEXT, UUID[], INTEGER) TO service_role;

COMMIT;
