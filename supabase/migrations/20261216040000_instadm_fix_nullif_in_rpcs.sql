-- =============================================================================
-- BIOLIO INSTADM PHASE 2 — REPLACE pg_catalog.nullif WITH NATIVE NULLIF IN RPCs
-- File: supabase/migrations/20261216040000_instadm_fix_nullif_in_rpcs.sql
--
-- Purpose:
--   In PostgreSQL grammar, NULLIF(a, b) is a SQL keyword construct (NullIfExpr),
--   not a schema-qualifiable pg_catalog.nullif() function. Replace all
--   pg_catalog.nullif(...) calls introduced in 20261216010000 with standard
--   NULLIF(...) forward-only across all 19 Phase 2 server-only RPCs while
--   preserving SET search_path = '' and strict service_role execute grants.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.instadm_create_rule_version(
  p_rule_id UUID,
  p_workspace_id UUID,
  p_actor_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rule public.automation_rules%ROWTYPE;
  v_next_ver INTEGER;
  v_version_id UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_rule
    FROM public.automation_rules
   WHERE id = p_rule_id AND workspace_id = p_workspace_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'RULE_NOT_FOUND');
  END IF;

  SELECT COALESCE(pg_catalog.max(version_number), 0) + 1
    INTO v_next_ver
    FROM public.instadm_rule_versions
   WHERE rule_id = p_rule_id;

  INSERT INTO public.instadm_rule_versions (
    rule_id, workspace_id, version_number, trigger_type, post_scope,
    media_ids, buffer_post_id, match_mode, keywords, whole_word,
    once_per_contact, response_config, created_by
  ) VALUES (
    v_rule.id, v_rule.workspace_id, v_next_ver, v_rule.trigger_type, v_rule.post_scope,
    v_rule.target_media_ids, v_rule.buffer_post_id, v_rule.conversa_match_mode,
    v_rule.keywords, v_rule.whole_word, v_rule.once_per_contact, v_rule.response_config,
    p_actor_user_id
  )
  RETURNING id INTO v_version_id;

  UPDATE public.automation_rules
     SET rule_version = v_next_ver,
         current_version_id = v_version_id,
         updated_at = pg_catalog.clock_timestamp()
   WHERE id = v_rule.id;

  RETURN jsonb_build_object('ok', true, 'version_id', v_version_id, 'version_number', v_next_ver);
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_create_rule_version(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_create_rule_version(UUID, UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_issue_oauth_nonce(
  p_nonce_hash TEXT,
  p_workspace_id UUID,
  p_user_id UUID,
  p_channel_type TEXT DEFAULT 'instagram',
  p_login_product TEXT DEFAULT 'instagram_login',
  p_redirect_to TEXT DEFAULT NULL,
  p_ttl_seconds INTEGER DEFAULT 600
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_ttl_seconds, 600), 60), 1800);
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_nonce_hash IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_nonce_hash)) < 32 THEN
    RAISE EXCEPTION 'Invalid OAuth nonce hash.' USING ERRCODE = '22023';
  END IF;

  DELETE FROM private_integrations.oauth_nonces
   WHERE expires_at < v_now - INTERVAL '1 day';

  INSERT INTO private_integrations.oauth_nonces (
    nonce_hash, workspace_id, user_id, channel_type, login_product, redirect_to, expires_at
  ) VALUES (
    pg_catalog.btrim(p_nonce_hash), p_workspace_id, p_user_id,
    p_channel_type, p_login_product, p_redirect_to,
    v_now + pg_catalog.make_interval(secs => v_ttl::double precision)
  );

  RETURN jsonb_build_object('ok', true, 'expires_at', v_now + pg_catalog.make_interval(secs => v_ttl::double precision));
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_issue_oauth_nonce(TEXT, UUID, UUID, TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_issue_oauth_nonce(TEXT, UUID, UUID, TEXT, TEXT, TEXT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_consume_oauth_nonce(
  p_nonce_hash TEXT,
  p_workspace_id UUID,
  p_user_id UUID,
  p_channel_type TEXT DEFAULT 'instagram'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.oauth_nonces%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.oauth_nonces
   WHERE nonce_hash = pg_catalog.btrim(COALESCE(p_nonce_hash, ''))
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_NOT_FOUND');
  END IF;
  IF v_row.consumed_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_ALREADY_CONSUMED');
  END IF;
  IF v_row.expires_at <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_EXPIRED');
  END IF;
  IF v_row.workspace_id <> p_workspace_id OR v_row.user_id <> p_user_id OR v_row.channel_type <> p_channel_type THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_BINDING_MISMATCH');
  END IF;

  UPDATE private_integrations.oauth_nonces
     SET consumed_at = v_now
   WHERE nonce_hash = v_row.nonce_hash;

  RETURN jsonb_build_object(
    'ok', true,
    'workspace_id', v_row.workspace_id,
    'user_id', v_row.user_id,
    'login_product', v_row.login_product,
    'redirect_to', v_row.redirect_to
  );
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_consume_oauth_nonce(TEXT, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_consume_oauth_nonce(TEXT, UUID, UUID, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_consume_mfa_code(
  p_user_id UUID,
  p_code_hash TEXT,
  p_window_seconds INTEGER DEFAULT 120
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_window_seconds, 120), 30), 600);
  v_inserted TEXT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  DELETE FROM private_integrations.mfa_used_codes
   WHERE user_id = p_user_id AND expires_at <= v_now;

  INSERT INTO private_integrations.mfa_used_codes (user_id, code_hash, expires_at)
  VALUES (p_user_id, p_code_hash, v_now + pg_catalog.make_interval(secs => v_ttl::double precision))
  ON CONFLICT (user_id, code_hash) DO NOTHING
  RETURNING code_hash INTO v_inserted;

  RETURN v_inserted IS NOT NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_consume_mfa_code(UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_consume_mfa_code(UUID, TEXT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_enqueue_inbound_event(
  p_workspace_id UUID,
  p_connection_id UUID,
  p_channel_type TEXT,
  p_provider_mode TEXT,
  p_event_kind TEXT,
  p_external_account_id TEXT,
  p_external_event_id TEXT,
  p_dedup_key TEXT,
  p_payload JSONB,
  p_signature_verified BOOLEAN,
  p_event_occurred_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_event_id UUID;
  v_job_id UUID;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_provider_mode = 'live' AND p_signature_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'Live inbound webhooks must have verified signatures before enqueueing.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.instadm_inbound_events (
    workspace_id, connection_id, channel_type, provider_mode, event_kind,
    external_account_id, external_event_id, dedup_key, signature_verified,
    status, payload, event_occurred_at, received_at
  ) VALUES (
    p_workspace_id, p_connection_id, p_channel_type, p_provider_mode, p_event_kind,
    p_external_account_id, p_external_event_id, p_dedup_key, p_signature_verified,
    'queued', COALESCE(p_payload, '{}'::JSONB), p_event_occurred_at, v_now
  )
  ON CONFLICT (dedup_key) DO NOTHING
  RETURNING id INTO v_event_id;

  IF v_event_id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'duplicate', true);
  END IF;

  INSERT INTO private_integrations.instadm_inbound_queue (
    inbound_event_id, workspace_id, connection_id, idempotency_key,
    status, available_at, created_at, updated_at
  ) VALUES (
    v_event_id, p_workspace_id, p_connection_id, 'inbound:' || p_dedup_key,
    'ready', v_now, v_now, v_now
  )
  RETURNING id INTO v_job_id;

  RETURN jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'inbound_event_id', v_event_id,
    'job_id', v_job_id
  );
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_enqueue_inbound_event(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_enqueue_inbound_event(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, TIMESTAMPTZ) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_worker_heartbeat(
  p_worker_id TEXT,
  p_queue_name TEXT DEFAULT 'all',
  p_lease_seconds INTEGER DEFAULT 90,
  p_hostname TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_lease_secs INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 90), 15), 600);
  v_exp TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_lease_secs::double precision);
  v_epoch BIGINT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO private_integrations.instadm_worker_leases (
    worker_id, queue_name, fence_epoch, hostname, started_at, last_heartbeat_at, lease_expires_at, status
  ) VALUES (
    p_worker_id, p_queue_name, 1, p_hostname, v_now, v_now, v_exp, 'active'
  )
  ON CONFLICT (worker_id) DO UPDATE
    SET queue_name = EXCLUDED.queue_name,
        hostname = COALESCE(EXCLUDED.hostname, private_integrations.instadm_worker_leases.hostname),
        last_heartbeat_at = v_now,
        lease_expires_at = v_exp,
        status = 'active'
  RETURNING fence_epoch INTO v_epoch;

  RETURN jsonb_build_object('ok', true, 'worker_id', p_worker_id, 'fence_epoch', v_epoch, 'lease_expires_at', v_exp);
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_worker_heartbeat(TEXT, TEXT, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_worker_heartbeat(TEXT, TEXT, INTEGER, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_claim_inbound_jobs(
  p_worker_id TEXT,
  p_batch_size INTEGER DEFAULT 10,
  p_lease_seconds INTEGER DEFAULT 60,
  p_hostname TEXT DEFAULT NULL
)
RETURNS TABLE(
  id UUID,
  inbound_event_id UUID,
  workspace_id UUID,
  connection_id UUID,
  idempotency_key TEXT,
  attempt_count INTEGER,
  max_attempts INTEGER,
  lease_token UUID,
  fence_token BIGINT,
  available_at TIMESTAMPTZ,
  lease_expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_batch_size, 10), 1), 50);
  v_lease_secs INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 5), 600);
  v_exp TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_lease_secs::double precision);
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  PERFORM public.instadm_worker_heartbeat(p_worker_id, 'inbound', GREATEST(v_lease_secs, 90), p_hostname);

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
     LIMIT v_limit
     FOR UPDATE OF q SKIP LOCKED
  ),
  claimed AS (
    UPDATE private_integrations.instadm_inbound_queue t
       SET status = 'leased',
           lease_owner = p_worker_id,
           lease_token = pg_catalog.gen_random_uuid(),
           fence_token = t.fence_token + 1,
           lease_expires_at = v_exp,
           attempt_count = t.attempt_count + 1,
           updated_at = v_now
      FROM candidate c
     WHERE t.id = c.id
     RETURNING t.*
  )
  SELECT
    cl.id,
    cl.inbound_event_id,
    cl.workspace_id,
    cl.connection_id,
    cl.idempotency_key,
    cl.attempt_count,
    cl.max_attempts,
    cl.lease_token,
    cl.fence_token,
    cl.available_at,
    cl.lease_expires_at
  FROM claimed cl;
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_claim_inbound_jobs(TEXT, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_claim_inbound_jobs(TEXT, INTEGER, INTEGER, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_complete_inbound_job(
  p_job_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_event_status TEXT DEFAULT 'processed'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_event_id UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_event_status NOT IN ('processed', 'ignored') THEN
    RAISE EXCEPTION 'Invalid completion event status: %', p_event_status USING ERRCODE = '22023';
  END IF;

  UPDATE private_integrations.instadm_inbound_queue q
     SET status = 'completed',
         completed_at = v_now,
         updated_at = v_now
   WHERE q.id = p_job_id
     AND q.status = 'leased'
     AND q.lease_owner = p_worker_id
     AND q.lease_token = p_lease_token
     AND q.fence_token = p_fence_token
     AND q.lease_expires_at > v_now
  RETURNING q.inbound_event_id INTO v_event_id;

  IF v_event_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LEASE_FENCE_LOST');
  END IF;

  UPDATE public.instadm_inbound_events
     SET status = p_event_status,
         processed_at = v_now
   WHERE id = v_event_id;

  UPDATE private_integrations.instadm_worker_leases
     SET processed_count = processed_count + 1,
         last_heartbeat_at = v_now
   WHERE worker_id = p_worker_id;

  RETURN jsonb_build_object('ok', true, 'job_id', p_job_id, 'inbound_event_id', v_event_id, 'event_status', p_event_status);
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_complete_inbound_job(UUID, TEXT, UUID, BIGINT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_complete_inbound_job(UUID, TEXT, UUID, BIGINT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_fail_inbound_job(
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
  v_backoff INTEGER := LEAST(GREATEST(COALESCE(p_backoff_seconds, 30), 1), 3600);
  v_row private_integrations.instadm_inbound_queue%ROWTYPE;
  v_dead BOOLEAN;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.instadm_inbound_queue
   WHERE id = p_job_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_row.status <> 'leased'
     OR v_row.lease_owner IS DISTINCT FROM p_worker_id
     OR v_row.lease_token IS DISTINCT FROM p_lease_token
     OR v_row.fence_token IS DISTINCT FROM p_fence_token
     OR v_row.lease_expires_at <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LEASE_FENCE_LOST');
  END IF;

  v_dead := (NOT COALESCE(p_retryable, TRUE)) OR (v_row.attempt_count >= v_row.max_attempts);

  UPDATE private_integrations.instadm_inbound_queue
     SET status = CASE WHEN v_dead THEN 'dead_letter' ELSE 'delayed' END,
         available_at = CASE WHEN v_dead THEN v_row.available_at ELSE v_now + pg_catalog.make_interval(secs => v_backoff::double precision) END,
         lease_owner = NULL,
         lease_token = NULL,
         lease_expires_at = NULL,
         last_error_code = pg_catalog.left(COALESCE(p_error_code, 'UNKNOWN'), 120),
         last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
         dead_lettered_at = CASE WHEN v_dead THEN v_now ELSE NULL END,
         updated_at = v_now
   WHERE id = v_row.id;

  IF v_dead THEN
    UPDATE public.instadm_inbound_events
       SET status = 'failed',
           processed_at = v_now
     WHERE id = v_row.inbound_event_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'status', CASE WHEN v_dead THEN 'dead_letter' ELSE 'delayed' END,
    'attempt_count', v_row.attempt_count,
    'max_attempts', v_row.max_attempts
  );
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_fail_inbound_job(UUID, TEXT, UUID, BIGINT, TEXT, TEXT, BOOLEAN, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_fail_inbound_job(UUID, TEXT, UUID, BIGINT, TEXT, TEXT, BOOLEAN, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_enqueue_outbound_delivery(
  p_workspace_id UUID,
  p_connection_id UUID,
  p_rule_id UUID,
  p_rule_version_id UUID,
  p_inbound_event_id UUID,
  p_contact_id UUID,
  p_contact_external_id TEXT,
  p_trigger_kind TEXT,
  p_external_event_id TEXT,
  p_dedup_key TEXT,
  p_once_per_contact BOOLEAN DEFAULT TRUE,
  p_matched_keyword TEXT DEFAULT NULL,
  p_rendered_payload JSONB DEFAULT '{}'::JSONB,
  p_stage TEXT DEFAULT 'PENDING',
  p_scheduled_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_sched TIMESTAMPTZ := COALESCE(p_scheduled_at, v_now);
  v_delivery_id UUID;
  v_job_id UUID;
  v_claimed_rule UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.instadm_deliveries (
    workspace_id, connection_id, rule_id, rule_version_id, inbound_event_id,
    contact_id, contact_external_id, trigger_kind, external_event_id, dedup_key,
    stage, status, matched_keyword, rendered_payload, scheduled_at, created_at, updated_at
  ) VALUES (
    p_workspace_id, p_connection_id, p_rule_id, p_rule_version_id, p_inbound_event_id,
    p_contact_id, p_contact_external_id, p_trigger_kind, p_external_event_id, p_dedup_key,
    p_stage, 'QUEUED', p_matched_keyword, COALESCE(p_rendered_payload, '{}'::JSONB), v_sched, v_now, v_now
  )
  ON CONFLICT (dedup_key) DO NOTHING
  RETURNING id INTO v_delivery_id;

  IF v_delivery_id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'duplicate', true, 'code', 'DUPLICATE_DELIVERY');
  END IF;

  IF COALESCE(p_once_per_contact, TRUE) IS TRUE AND p_rule_id IS NOT NULL AND p_contact_id IS NOT NULL THEN
    INSERT INTO public.instadm_once_per_contact (
      rule_id, workspace_id, contact_id, delivery_id, created_at
    ) VALUES (
      p_rule_id, p_workspace_id, p_contact_id, v_delivery_id, v_now
    )
    ON CONFLICT (rule_id, contact_id) DO NOTHING
    RETURNING rule_id INTO v_claimed_rule;

    IF v_claimed_rule IS NULL THEN
      UPDATE public.instadm_deliveries
         SET status = 'SKIPPED',
             stage = 'COMPLETED',
             last_error_code = 'ONCE_PER_CONTACT',
             last_error_message = 'Contact already received this automation.',
             updated_at = v_now
       WHERE id = v_delivery_id;

      RETURN jsonb_build_object(
        'ok', true,
        'duplicate', false,
        'skipped', true,
        'reason', 'ONCE_PER_CONTACT',
        'delivery_id', v_delivery_id
      );
    END IF;
  END IF;

  INSERT INTO private_integrations.instadm_outbound_queue (
    delivery_id, workspace_id, connection_id, idempotency_key,
    status, available_at, created_at, updated_at
  ) VALUES (
    v_delivery_id, p_workspace_id, p_connection_id, 'outbound:' || p_dedup_key,
    'ready', v_sched, v_now, v_now
  )
  RETURNING id INTO v_job_id;

  RETURN jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'skipped', false,
    'delivery_id', v_delivery_id,
    'job_id', v_job_id
  );
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_enqueue_outbound_delivery(UUID, UUID, UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, JSONB, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_enqueue_outbound_delivery(UUID, UUID, UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, JSONB, TEXT, TIMESTAMPTZ) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_release_once_per_contact(
  p_rule_id UUID,
  p_contact_id UUID,
  p_delivery_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.instadm_once_per_contact
   WHERE rule_id = p_rule_id
     AND contact_id = p_contact_id
     AND delivery_id = p_delivery_id
  RETURNING rule_id INTO v_deleted;

  RETURN v_deleted IS NOT NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_release_once_per_contact(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_release_once_per_contact(UUID, UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_claim_outbound_jobs(
  p_worker_id TEXT,
  p_batch_size INTEGER DEFAULT 10,
  p_lease_seconds INTEGER DEFAULT 60,
  p_hostname TEXT DEFAULT NULL
)
RETURNS TABLE(
  id UUID,
  delivery_id UUID,
  workspace_id UUID,
  connection_id UUID,
  idempotency_key TEXT,
  attempt_count INTEGER,
  max_attempts INTEGER,
  lease_token UUID,
  fence_token BIGINT,
  available_at TIMESTAMPTZ,
  lease_expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_batch_size, 10), 1), 50);
  v_lease_secs INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 5), 600);
  v_exp TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_lease_secs::double precision);
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  PERFORM public.instadm_worker_heartbeat(p_worker_id, 'outbound', GREATEST(v_lease_secs, 90), p_hostname);

  RETURN QUERY
  WITH candidate AS (
    SELECT q.id
      FROM private_integrations.instadm_outbound_queue q
     WHERE (
         (q.status IN ('ready', 'delayed') AND q.available_at <= v_now)
         OR (q.status = 'leased' AND q.lease_expires_at <= v_now)
       )
       AND q.attempt_count < q.max_attempts
     ORDER BY q.available_at ASC, q.created_at ASC
     LIMIT v_limit
     FOR UPDATE OF q SKIP LOCKED
  ),
  claimed AS (
    UPDATE private_integrations.instadm_outbound_queue t
       SET status = 'leased',
           lease_owner = p_worker_id,
           lease_token = pg_catalog.gen_random_uuid(),
           fence_token = t.fence_token + 1,
           lease_expires_at = v_exp,
           attempt_count = t.attempt_count + 1,
           updated_at = v_now
      FROM candidate c
     WHERE t.id = c.id
     RETURNING t.*
  )
  SELECT
    cl.id,
    cl.delivery_id,
    cl.workspace_id,
    cl.connection_id,
    cl.idempotency_key,
    cl.attempt_count,
    cl.max_attempts,
    cl.lease_token,
    cl.fence_token,
    cl.available_at,
    cl.lease_expires_at
  FROM claimed cl;
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_claim_outbound_jobs(TEXT, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_claim_outbound_jobs(TEXT, INTEGER, INTEGER, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_renew_outbound_lease(
  p_job_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_lease_seconds INTEGER DEFAULT 60
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_lease_secs INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 5), 600);
  v_new_exp TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_lease_secs::double precision);
  v_id UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  UPDATE private_integrations.instadm_outbound_queue
     SET lease_expires_at = v_new_exp,
         updated_at = v_now
   WHERE id = p_job_id
     AND status = 'leased'
     AND lease_owner = p_worker_id
     AND lease_token = p_lease_token
     AND fence_token = p_fence_token
     AND lease_expires_at > v_now
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LEASE_FENCE_LOST');
  END IF;

  UPDATE private_integrations.instadm_worker_leases
     SET last_heartbeat_at = v_now,
         lease_expires_at = GREATEST(lease_expires_at, v_new_exp)
   WHERE worker_id = p_worker_id;

  RETURN jsonb_build_object('ok', true, 'lease_expires_at', v_new_exp);
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_renew_outbound_lease(UUID, TEXT, UUID, BIGINT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_renew_outbound_lease(UUID, TEXT, UUID, BIGINT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_acquire_account_rate_slot(
  p_connection_id UUID,
  p_delivery_id UUID DEFAULT NULL,
  p_max_per_hour INTEGER DEFAULT 750
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_conn public.instagram_connections%ROWTYPE;
  v_live_enabled BOOLEAN := FALSE;
  v_dispatch_kill BOOLEAN := FALSE;
  v_ceiling INTEGER;
  v_used INTEGER;
  v_oldest_exp TIMESTAMPTZ;
  v_retry_secs INTEGER;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pg_catalog.bool_or(is_enabled), FALSE)
    INTO v_dispatch_kill
    FROM public.feature_flags
   WHERE key = 'killswitch.automation_dispatch';
  IF v_dispatch_kill THEN
    RETURN jsonb_build_object('allowed', false, 'code', 'DISPATCH_KILLSWITCH_ACTIVE');
  END IF;

  SELECT * INTO v_conn
    FROM public.instagram_connections
   WHERE id = p_connection_id
   FOR UPDATE;
  IF NOT FOUND OR v_conn.status <> 'connected' OR v_conn.is_paused = TRUE THEN
    RETURN jsonb_build_object('allowed', false, 'code', 'CONNECTION_NOT_ELIGIBLE');
  END IF;

  IF v_conn.provider_mode = 'live' THEN
    SELECT COALESCE(pg_catalog.bool_or(is_enabled), FALSE)
      INTO v_live_enabled
      FROM public.feature_flags
     WHERE key = 'feature.instagram_automation_enabled';
    IF NOT v_live_enabled THEN
      RETURN jsonb_build_object('allowed', false, 'code', 'AUTOMATION_DISABLED');
    END IF;
  END IF;

  DELETE FROM private_integrations.instadm_rate_windows
   WHERE connection_id = p_connection_id
     AND window_expires_at <= v_now;

  SELECT count(*)::INTEGER, pg_catalog.min(window_expires_at)
    INTO v_used, v_oldest_exp
    FROM private_integrations.instadm_rate_windows
   WHERE connection_id = p_connection_id
     AND window_expires_at > v_now;

  v_ceiling := LEAST(GREATEST(COALESCE(p_max_per_hour, 750), 1), LEAST(v_conn.hourly_ceiling, 750));

  IF v_used >= v_ceiling THEN
    v_retry_secs := GREATEST(1, COALESCE(pg_catalog.ceil(EXTRACT(EPOCH FROM (v_oldest_exp - v_now)))::INTEGER, 60));
    RETURN jsonb_build_object(
      'allowed', false,
      'code', 'HOURLY_RATE_LIMIT_REACHED',
      'used', v_used,
      'ceiling', v_ceiling,
      'retry_after_seconds', v_retry_secs,
      'next_slot_at', v_oldest_exp
    );
  END IF;

  INSERT INTO private_integrations.instadm_rate_windows (
    connection_id, delivery_id, sent_at, window_expires_at
  ) VALUES (
    p_connection_id, p_delivery_id, v_now, v_now + INTERVAL '1 hour'
  );

  RETURN jsonb_build_object(
    'allowed', true,
    'used', v_used + 1,
    'ceiling', v_ceiling
  );
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_acquire_account_rate_slot(UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_acquire_account_rate_slot(UUID, UUID, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_reschedule_outbound_rate_limited(
  p_job_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_next_available_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_next TIMESTAMPTZ := GREATEST(COALESCE(p_next_available_at, v_now + INTERVAL '60 seconds'), v_now + INTERVAL '1 second');
  v_id UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  UPDATE private_integrations.instadm_outbound_queue t
     SET status = 'delayed',
         available_at = v_next,
         attempt_count = GREATEST(0, t.attempt_count - 1),
         lease_owner = NULL,
         lease_token = NULL,
         lease_expires_at = NULL,
         last_error_code = 'HOURLY_RATE_LIMIT_DELAYED',
         updated_at = v_now
   WHERE t.id = p_job_id
     AND t.status = 'leased'
     AND t.lease_owner = p_worker_id
     AND t.lease_token = p_lease_token
     AND t.fence_token = p_fence_token
     AND t.lease_expires_at > v_now
  RETURNING t.id INTO v_id;

  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LEASE_FENCE_LOST');
  END IF;

  RETURN jsonb_build_object('ok', true, 'available_at', v_next);
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_reschedule_outbound_rate_limited(UUID, TEXT, UUID, BIGINT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_reschedule_outbound_rate_limited(UUID, TEXT, UUID, BIGINT, TIMESTAMPTZ) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_finish_outbound_job(
  p_job_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_outcome TEXT,
  p_delivery_status TEXT DEFAULT NULL,
  p_delivery_stage TEXT DEFAULT NULL,
  p_error_code TEXT DEFAULT NULL,
  p_error_message TEXT DEFAULT NULL,
  p_provider_message_id TEXT DEFAULT NULL,
  p_retry_after_seconds INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.instadm_outbound_queue%ROWTYPE;
  v_backoff INTEGER := LEAST(GREATEST(COALESCE(p_retry_after_seconds, 30), 1), 3600);
  v_next_queue_status TEXT;
  v_next_deliv_status TEXT;
  v_next_stage TEXT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_outcome NOT IN ('sent', 'awaiting_response', 'skipped', 'canceled', 'transient_error', 'permanent_error', 'outcome_unknown') THEN
    RAISE EXCEPTION 'Invalid outbound outcome: %', p_outcome USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.instadm_outbound_queue
   WHERE id = p_job_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_row.status <> 'leased'
     OR v_row.lease_owner IS DISTINCT FROM p_worker_id
     OR v_row.lease_token IS DISTINCT FROM p_lease_token
     OR v_row.fence_token IS DISTINCT FROM p_fence_token
     OR v_row.lease_expires_at <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LEASE_FENCE_LOST');
  END IF;

  IF p_outcome IN ('sent', 'awaiting_response', 'skipped', 'canceled') THEN
    v_next_queue_status := 'completed';
    v_next_deliv_status := COALESCE(p_delivery_status, CASE p_outcome
      WHEN 'sent' THEN 'SENT'
      WHEN 'awaiting_response' THEN 'AWAITING_RESPONSE'
      WHEN 'skipped' THEN 'SKIPPED'
      ELSE 'CANCELED'
    END);
    v_next_stage := COALESCE(p_delivery_stage, CASE p_outcome WHEN 'awaiting_response' THEN 'AWAITING_OPENING' ELSE 'COMPLETED' END);

    UPDATE private_integrations.instadm_outbound_queue
       SET status = 'completed',
           completed_at = v_now,
           updated_at = v_now
     WHERE id = v_row.id;

    UPDATE public.instadm_deliveries
       SET status = v_next_deliv_status,
           stage = v_next_stage,
           provider_message_id = COALESCE(p_provider_message_id, provider_message_id),
           sent_at = CASE WHEN v_next_deliv_status = 'SENT' THEN COALESCE(sent_at, v_now) ELSE sent_at END,
           last_error_code = CASE WHEN p_outcome IN ('skipped', 'canceled') THEN p_error_code ELSE NULL END,
           last_error_message = CASE WHEN p_outcome IN ('skipped', 'canceled') THEN pg_catalog.left(COALESCE(p_error_message, ''), 500) ELSE NULL END,
           attempt_count = v_row.attempt_count,
           updated_at = v_now
     WHERE id = v_row.delivery_id;

    UPDATE private_integrations.instadm_worker_leases
       SET processed_count = processed_count + 1,
           last_heartbeat_at = v_now
     WHERE worker_id = p_worker_id;

  ELSIF p_outcome = 'outcome_unknown' THEN
    v_next_queue_status := 'outcome_unknown';
    v_next_deliv_status := 'OUTCOME_UNKNOWN';

    UPDATE private_integrations.instadm_outbound_queue
       SET status = 'outcome_unknown',
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           last_error_code = COALESCE(pg_catalog.left(p_error_code, 120), 'OUTCOME_UNKNOWN'),
           last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
           outcome_unknown_at = v_now,
           updated_at = v_now
     WHERE id = v_row.id;

    UPDATE public.instadm_deliveries
       SET status = 'OUTCOME_UNKNOWN',
           last_error_code = COALESCE(pg_catalog.left(p_error_code, 120), 'OUTCOME_UNKNOWN'),
           last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
           attempt_count = v_row.attempt_count,
           updated_at = v_now
     WHERE id = v_row.delivery_id;

  ELSIF p_outcome = 'permanent_error' OR v_row.attempt_count >= v_row.max_attempts THEN
    v_next_queue_status := 'dead_letter';
    v_next_deliv_status := 'FAILED';

    UPDATE private_integrations.instadm_outbound_queue
       SET status = 'dead_letter',
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           last_error_code = pg_catalog.left(COALESCE(p_error_code, 'PERMANENT_ERROR'), 120),
           last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
           dead_lettered_at = v_now,
           updated_at = v_now
     WHERE id = v_row.id;

    UPDATE public.instadm_deliveries
       SET status = 'FAILED',
           last_error_code = pg_catalog.left(COALESCE(p_error_code, 'PERMANENT_ERROR'), 120),
           last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
           attempt_count = v_row.attempt_count,
           updated_at = v_now
     WHERE id = v_row.delivery_id;

  ELSE
    v_next_queue_status := 'delayed';
    v_next_deliv_status := 'QUEUED';

    UPDATE private_integrations.instadm_outbound_queue
       SET status = 'delayed',
           available_at = v_now + pg_catalog.make_interval(secs => v_backoff::double precision),
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           last_error_code = pg_catalog.left(COALESCE(p_error_code, 'TRANSIENT_ERROR'), 120),
           last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
           updated_at = v_now
     WHERE id = v_row.id;

    UPDATE public.instadm_deliveries
       SET status = 'QUEUED',
           last_error_code = pg_catalog.left(COALESCE(p_error_code, 'TRANSIENT_ERROR'), 120),
           last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
           attempt_count = v_row.attempt_count,
           updated_at = v_now
     WHERE id = v_row.delivery_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'queue_status', v_next_queue_status,
    'delivery_status', v_next_deliv_status
  );
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_finish_outbound_job(UUID, TEXT, UUID, BIGINT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_finish_outbound_job(UUID, TEXT, UUID, BIGINT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_reclaim_expired_leases()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_inbound INTEGER := 0;
  v_outbound INTEGER := 0;
  v_out_delivery_ids UUID[];
  v_in_event_ids UUID[];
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
           last_error_code = 'LEASE_EXHAUSTED',
           last_error_message = 'Worker lease expired at max_attempts.',
           dead_lettered_at = v_now,
           updated_at = v_now
     WHERE q.status = 'leased'
       AND q.lease_expires_at <= v_now
       AND q.attempt_count >= q.max_attempts
    RETURNING q.inbound_event_id
  )
  SELECT pg_catalog.count(*)::INTEGER, COALESCE(pg_catalog.array_agg(inbound_event_id), ARRAY[]::UUID[])
    INTO v_inbound, v_in_event_ids
    FROM dead_in;

  IF pg_catalog.cardinality(v_in_event_ids) > 0 THEN
    UPDATE public.instadm_inbound_events
       SET status = 'failed', processed_at = v_now
     WHERE id = ANY(v_in_event_ids);
  END IF;

  WITH dead_out AS (
    UPDATE private_integrations.instadm_outbound_queue q
       SET status = 'dead_letter',
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           last_error_code = 'LEASE_EXHAUSTED',
           last_error_message = 'Worker lease expired at max_attempts.',
           dead_lettered_at = v_now,
           updated_at = v_now
     WHERE q.status = 'leased'
       AND q.lease_expires_at <= v_now
       AND q.attempt_count >= q.max_attempts
    RETURNING q.delivery_id
  )
  SELECT pg_catalog.count(*)::INTEGER, COALESCE(pg_catalog.array_agg(delivery_id), ARRAY[]::UUID[])
    INTO v_outbound, v_out_delivery_ids
    FROM dead_out;

  IF pg_catalog.cardinality(v_out_delivery_ids) > 0 THEN
    UPDATE public.instadm_deliveries
       SET status = 'FAILED',
           last_error_code = 'LEASE_EXHAUSTED',
           last_error_message = 'Worker lease expired at max_attempts.',
           updated_at = v_now
     WHERE id = ANY(v_out_delivery_ids);
  END IF;

  UPDATE private_integrations.instadm_worker_leases
     SET status = 'stopped'
   WHERE status = 'active' AND lease_expires_at <= v_now;

  RETURN jsonb_build_object('reclaimed_inbound', v_inbound, 'reclaimed_outbound', v_outbound);
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_reclaim_expired_leases() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_reclaim_expired_leases() TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_replay_dead_letter_jobs(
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
  v_delivery_ids UUID[];
  v_event_ids UUID[];
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_queue NOT IN ('inbound', 'outbound') THEN
    RAISE EXCEPTION 'Invalid queue name: %', p_queue USING ERRCODE = '22023';
  END IF;

  IF p_queue = 'inbound' THEN
    WITH picked AS (
      SELECT id
        FROM private_integrations.instadm_inbound_queue
       WHERE status = 'dead_letter'
         AND (p_job_ids IS NULL OR id = ANY(p_job_ids))
       ORDER BY dead_lettered_at ASC NULLS LAST, created_at ASC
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
             updated_at = v_now
        FROM picked p
       WHERE q.id = p.id
       RETURNING q.inbound_event_id
    )
    SELECT pg_catalog.count(*)::INTEGER, COALESCE(pg_catalog.array_agg(inbound_event_id), ARRAY[]::UUID[])
      INTO v_replayed, v_event_ids
      FROM updated;

    IF pg_catalog.cardinality(v_event_ids) > 0 THEN
      UPDATE public.instadm_inbound_events
         SET status = 'queued', processed_at = NULL
       WHERE id = ANY(v_event_ids);
    END IF;
  ELSE
    WITH picked AS (
      SELECT id
        FROM private_integrations.instadm_outbound_queue
       WHERE status = 'dead_letter'
         AND (p_job_ids IS NULL OR id = ANY(p_job_ids))
       ORDER BY dead_lettered_at ASC NULLS LAST, created_at ASC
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
             updated_at = v_now
        FROM picked p
       WHERE q.id = p.id
       RETURNING q.delivery_id
    )
    SELECT pg_catalog.count(*)::INTEGER, COALESCE(pg_catalog.array_agg(delivery_id), ARRAY[]::UUID[])
      INTO v_replayed, v_delivery_ids
      FROM updated;

    IF pg_catalog.cardinality(v_delivery_ids) > 0 THEN
      UPDATE public.instadm_deliveries
         SET status = 'QUEUED', updated_at = v_now
       WHERE id = ANY(v_delivery_ids);
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true, 'queue', p_queue, 'replayed', v_replayed);
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_replay_dead_letter_jobs(TEXT, UUID[], INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_replay_dead_letter_jobs(TEXT, UUID[], INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_get_queue_health(
  p_actor_user_id UUID,
  p_actor_role_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_inbound JSONB;
  v_outbound JSONB;
  v_workers JSONB;
  v_webhook JSONB;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF NOT (
    private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'queues.read')
    OR private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'automation.read')
  ) THEN
    RAISE EXCEPTION 'Queue health read permission is required.' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'ready', pg_catalog.count(*) FILTER (WHERE status = 'ready')::INTEGER,
    'delayed', pg_catalog.count(*) FILTER (WHERE status = 'delayed')::INTEGER,
    'leased', pg_catalog.count(*) FILTER (WHERE status = 'leased')::INTEGER,
    'completed', pg_catalog.count(*) FILTER (WHERE status = 'completed')::INTEGER,
    'dead_letter', pg_catalog.count(*) FILTER (WHERE status = 'dead_letter')::INTEGER,
    'expired_leases', pg_catalog.count(*) FILTER (WHERE status = 'leased' AND lease_expires_at <= v_now)::INTEGER
  ) INTO v_inbound
  FROM private_integrations.instadm_inbound_queue;

  SELECT jsonb_build_object(
    'ready', pg_catalog.count(*) FILTER (WHERE status = 'ready')::INTEGER,
    'delayed', pg_catalog.count(*) FILTER (WHERE status = 'delayed')::INTEGER,
    'leased', pg_catalog.count(*) FILTER (WHERE status = 'leased')::INTEGER,
    'completed', pg_catalog.count(*) FILTER (WHERE status = 'completed')::INTEGER,
    'dead_letter', pg_catalog.count(*) FILTER (WHERE status = 'dead_letter')::INTEGER,
    'outcome_unknown', pg_catalog.count(*) FILTER (WHERE status = 'outcome_unknown')::INTEGER,
    'expired_leases', pg_catalog.count(*) FILTER (WHERE status = 'leased' AND lease_expires_at <= v_now)::INTEGER
  ) INTO v_outbound
  FROM private_integrations.instadm_outbound_queue;

  SELECT COALESCE(pg_catalog.jsonb_agg(jsonb_build_object(
    'worker_id', w.worker_id,
    'queue_name', w.queue_name,
    'status', w.status,
    'last_heartbeat_at', w.last_heartbeat_at,
    'lease_expires_at', w.lease_expires_at,
    'processed_count', w.processed_count
  ) ORDER BY w.last_heartbeat_at DESC), '[]'::JSONB)
  INTO v_workers
  FROM private_integrations.instadm_worker_leases w
  WHERE w.status = 'active' AND w.lease_expires_at > v_now;

  SELECT COALESCE(pg_catalog.jsonb_agg(jsonb_build_object(
    'channel_type', ws.channel_type,
    'verified_at', ws.verified_at,
    'last_event_at', ws.last_event_at
  )), '[]'::JSONB)
  INTO v_webhook
  FROM public.instadm_webhook_status ws;

  RETURN jsonb_build_object(
    'observed_at', v_now,
    'inbound_queue', v_inbound,
    'outbound_queue', v_outbound,
    'active_workers', v_workers,
    'webhook_status', v_webhook
  );
END;
$$;
REVOKE ALL ON FUNCTION public.instadm_get_queue_health(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_queue_health(UUID, TEXT) TO service_role;

COMMIT;
