-- =============================================================================
-- BIOLIO INSTADM PHASE 6 — COMPLETE INBOUND AUTOMATION ENGINE FOUNDATION
-- File: supabase/migrations/20261217040000_instadm_phase6_automation_engine.sql
--
-- Forward-only schema, index, Buffer cache & SECURITY DEFINER RPC foundation
-- preserving all Phases 1-5.1 BioLink & InstaDM contracts, RLS boundaries, and
-- live automation fail-closed locks (`feature.instagram_automation_enabled = false`).
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. EXTEND public.instadm_deliveries & public.instadm_delivery_actions
-- =============================================================================
ALTER TABLE public.instadm_deliveries
  ADD COLUMN IF NOT EXISTS trigger_text TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS follow_prompts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS public_reply_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS public_reply_error TEXT,
  ADD COLUMN IF NOT EXISTS failed_at TIMESTAMPTZ;

ALTER TABLE public.instadm_deliveries
  DROP CONSTRAINT IF EXISTS chk_instadm_deliveries_follow_prompts,
  ADD CONSTRAINT chk_instadm_deliveries_follow_prompts
    CHECK (follow_prompts >= 0 AND follow_prompts <= 20);

CREATE INDEX IF NOT EXISTS idx_instadm_deliveries_ws_rule_created
  ON public.instadm_deliveries (workspace_id, rule_id, created_at DESC, id DESC)
  WHERE rule_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_instadm_deliveries_ws_status_created
  ON public.instadm_deliveries (workspace_id, status, created_at DESC, id DESC);

ALTER TABLE public.instadm_delivery_actions
  ADD COLUMN IF NOT EXISTS step_tag TEXT NOT NULL DEFAULT 'default',
  ADD COLUMN IF NOT EXISTS request_summary JSONB NOT NULL DEFAULT '{}'::jsonb;

-- =============================================================================
-- 2. STEP-BASED OUTBOUND QUEUE UPGRADE & BUFFER API CACHE (NO REDIS)
-- =============================================================================
DO $$
DECLARE
  v_conname TEXT;
BEGIN
  -- Allow multiple sequential step jobs ('start', 'postback') per delivery_id
  -- while retaining strict uniqueness on idempotency_key ('start:<id>', 'tap:<id>:<stage>:<prompts>').
  FOR v_conname IN
    SELECT c.conname
      FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.conrelid = 'private_integrations.instadm_outbound_queue'::regclass
       AND c.contype = 'u'
       AND pg_catalog.array_length(c.conkey, 1) = 1
       AND a.attname = 'delivery_id'
  LOOP
    EXECUTE pg_catalog.format('ALTER TABLE private_integrations.instadm_outbound_queue DROP CONSTRAINT IF EXISTS %I;', v_conname);
  END LOOP;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_fk_instadm_outbound_queue_delivery
  ON private_integrations.instadm_outbound_queue (delivery_id);

ALTER TABLE private_integrations.instadm_outbound_queue
  ADD COLUMN IF NOT EXISTS job_kind TEXT NOT NULL DEFAULT 'start',
  ADD COLUMN IF NOT EXISTS job_context JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS deferral_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE private_integrations.instadm_outbound_queue
  DROP CONSTRAINT IF EXISTS chk_instadm_outbound_queue_job_kind,
  ADD CONSTRAINT chk_instadm_outbound_queue_job_kind
    CHECK (job_kind IN ('start', 'postback')),
  DROP CONSTRAINT IF EXISTS chk_instadm_outbound_queue_deferral_count,
  ADD CONSTRAINT chk_instadm_outbound_queue_deferral_count
    CHECK (deferral_count >= 0);

CREATE TABLE IF NOT EXISTS private_integrations.buffer_api_cache (
  workspace_id UUID NOT NULL REFERENCES public.instadm_buffer_integrations(workspace_id) ON DELETE CASCADE,
  cache_key TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(cache_key)) BETWEEN 1 AND 64),
  payload JSONB NOT NULL DEFAULT '[]'::jsonb,
  expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, cache_key)
);

CREATE INDEX IF NOT EXISTS idx_fk_buffer_api_cache_workspace
  ON private_integrations.buffer_api_cache (workspace_id);

ALTER TABLE private_integrations.buffer_api_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE private_integrations.buffer_api_cache FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE private_integrations.buffer_api_cache TO service_role;
DROP POLICY IF EXISTS deny_all_client_access ON private_integrations.buffer_api_cache;
CREATE POLICY deny_all_client_access
  ON private_integrations.buffer_api_cache
  FOR ALL TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- =============================================================================
-- 3. FORWARD-ONLY FIXES FOR PHASE 5 LEASE REAPER & QUEUE SUMMARY DRIFT
-- =============================================================================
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
  v_dead_out_ids UUID[];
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
  )
  SELECT pg_catalog.count(*)::INTEGER, COALESCE(pg_catalog.array_agg(delivery_id), ARRAY[]::UUID[])
    INTO v_out_dead, v_dead_out_ids
    FROM dead_out;

  IF pg_catalog.cardinality(v_dead_out_ids) > 0 THEN
    UPDATE public.instadm_deliveries d
       SET status = 'FAILED',
           stage = 'COMPLETED',
           last_error_code = COALESCE(d.last_error_code, 'LEASE_EXPIRED_MAX_ATTEMPTS'),
           last_error_message = COALESCE(d.last_error_message, 'Outbound worker lease expired at maximum attempts.'),
           failed_at = COALESCE(d.failed_at, v_now),
           updated_at = v_now
     WHERE d.id = ANY(v_dead_out_ids)
       AND d.status IN ('QUEUED', 'PROCESSING');

    DELETE FROM public.instadm_once_per_contact opc
     USING public.instadm_deliveries d
     WHERE opc.delivery_id = d.id
       AND d.id = ANY(v_dead_out_ids)
       AND d.status = 'FAILED';
  END IF;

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
       SET status = 'QUEUED',
           updated_at = v_now
      FROM retry_out ro
     WHERE d.id = ro.delivery_id
       AND d.status = 'PROCESSING'
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_out_retry FROM retry_out;

  UPDATE private_integrations.instadm_worker_leases
     SET status = 'stopped'
   WHERE status = 'active' AND lease_expires_at <= v_now;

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
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'completed'), 0)::BIGINT AS sent_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'dead_letter'), 0)::BIGINT AS dead_letter_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'outcome_unknown'), 0)::BIGINT AS outcome_unknown_count
    INTO v_out_counts
    FROM private_integrations.instadm_outbound_queue q
    LEFT JOIN public.instagram_connections c ON c.id = q.connection_id
   WHERE q.workspace_id = p_workspace_id
     AND (v_mode IS NULL OR c.provider_mode = v_mode);

  SELECT COALESCE(pg_catalog.jsonb_agg(f), '[]'::jsonb) INTO v_failures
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
    COALESCE(pg_catalog.count(*) FILTER (WHERE wl.queue_name IN ('inbound', 'all') AND wl.lease_expires_at > v_now), 0)::INTEGER AS active_inbound_workers,
    MAX(wl.last_heartbeat_at) FILTER (WHERE wl.queue_name IN ('inbound', 'all')) AS last_inbound_heartbeat_at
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

-- =============================================================================
-- 4. CONTACTS UPSERT & PROFILE REFRESH RPC
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_touch_contact(
  p_workspace_id UUID,
  p_connection_id UUID,
  p_external_user_id TEXT,
  p_username TEXT DEFAULT NULL,
  p_display_name TEXT DEFAULT NULL,
  p_avatar_url TEXT DEFAULT NULL,
  p_is_follower BOOLEAN DEFAULT NULL,
  p_interaction_type TEXT DEFAULT NULL,
  p_count_interaction BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ext_user TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_external_user_id, '')), '');
  v_username TEXT := NULLIF(pg_catalog.regexp_replace(pg_catalog.btrim(COALESCE(p_username, '')), '^@+', ''), '');
  v_display TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_display_name, '')), '');
  v_avatar TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_avatar_url, '')), '');
  v_int_type TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_interaction_type, '')), '');
  v_row public.instadm_contacts%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_workspace_id IS NULL OR p_connection_id IS NULL OR v_ext_user IS NULL THEN
    RAISE EXCEPTION 'workspace_id, connection_id, and external_user_id are required.' USING ERRCODE = '22023';
  END IF;

  IF v_int_type IS NOT NULL AND v_int_type NOT IN ('comment', 'message', 'story_reply', 'postback') THEN
    RAISE EXCEPTION 'Invalid interaction_type: %', v_int_type USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.instagram_connections ic
     WHERE ic.id = p_connection_id
       AND ic.workspace_id = p_workspace_id
  ) THEN
    RAISE EXCEPTION 'CONNECTION_NOT_FOUND: Connection does not belong to workspace.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.instadm_contacts (
    workspace_id,
    connection_id,
    external_user_id,
    username,
    display_name,
    avatar_url,
    is_follower,
    follower_checked_at,
    first_seen_at,
    last_seen_at,
    last_interaction_at,
    last_interaction_type,
    interaction_count,
    created_at,
    updated_at
  ) VALUES (
    p_workspace_id,
    p_connection_id,
    v_ext_user,
    v_username,
    v_display,
    v_avatar,
    p_is_follower,
    CASE WHEN p_is_follower IS NOT NULL THEN v_now ELSE NULL END,
    v_now,
    v_now,
    CASE WHEN p_count_interaction THEN v_now ELSE NULL END,
    CASE WHEN p_count_interaction THEN v_int_type ELSE NULL END,
    CASE WHEN p_count_interaction THEN 1 ELSE 0 END,
    v_now,
    v_now
  )
  ON CONFLICT (connection_id, external_user_id) DO UPDATE SET
    username = COALESCE(EXCLUDED.username, public.instadm_contacts.username),
    display_name = COALESCE(EXCLUDED.display_name, public.instadm_contacts.display_name),
    avatar_url = COALESCE(EXCLUDED.avatar_url, public.instadm_contacts.avatar_url),
    is_follower = COALESCE(p_is_follower, public.instadm_contacts.is_follower),
    follower_checked_at = CASE
      WHEN p_is_follower IS NOT NULL THEN v_now
      ELSE public.instadm_contacts.follower_checked_at
    END,
    last_seen_at = v_now,
    last_interaction_at = CASE
      WHEN p_count_interaction THEN v_now
      ELSE public.instadm_contacts.last_interaction_at
    END,
    last_interaction_type = CASE
      WHEN p_count_interaction AND v_int_type IS NOT NULL THEN v_int_type
      ELSE public.instadm_contacts.last_interaction_type
    END,
    interaction_count = CASE
      WHEN p_count_interaction THEN public.instadm_contacts.interaction_count + 1
      ELSE public.instadm_contacts.interaction_count
    END,
    updated_at = v_now
  RETURNING * INTO v_row;

  RETURN jsonb_build_object('ok', true, 'contact', pg_catalog.to_jsonb(v_row));
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_touch_contact(UUID, UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_touch_contact(UUID, UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, BOOLEAN) TO service_role;

-- =============================================================================
-- 5. TRANSACTIONAL AUTOMATION RULE CRUD, LINK SYNC, VERSIONS & SCOPE BINDING
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_save_automation_rule(
  p_workspace_id UUID,
  p_actor_user_id UUID DEFAULT NULL,
  p_rule_id UUID DEFAULT NULL,
  p_connection_id UUID DEFAULT NULL,
  p_name TEXT DEFAULT NULL,
  p_status TEXT DEFAULT 'DRAFT',
  p_trigger_type TEXT DEFAULT 'COMMENT',
  p_post_scope TEXT DEFAULT 'ANY',
  p_media_ids TEXT[] DEFAULT ARRAY[]::TEXT[],
  p_buffer_post_id TEXT DEFAULT NULL,
  p_match_mode TEXT DEFAULT 'KEYWORDS',
  p_keywords TEXT[] DEFAULT ARRAY[]::TEXT[],
  p_whole_word BOOLEAN DEFAULT TRUE,
  p_once_per_contact BOOLEAN DEFAULT TRUE,
  p_response_config JSONB DEFAULT '{}'::jsonb,
  p_tracked_links JSONB DEFAULT '[]'::jsonb,
  p_priority INTEGER DEFAULT 100
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_name TEXT := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_name, '')), 80), '');
  v_status TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_status, 'DRAFT')));
  v_trigger TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_trigger_type, 'COMMENT')));
  v_post_scope TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_post_scope, 'ANY')));
  v_match_mode TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_match_mode, 'KEYWORDS')));
  v_ws RECORD;
  v_ent RECORD;
  v_conn public.instagram_connections%ROWTYPE;
  v_existing public.automation_rules%ROWTYPE;
  v_rule public.automation_rules%ROWTYPE;
  v_media_ids TEXT[];
  v_keywords TEXT[];
  v_buffer_post_id TEXT;
  v_armed_at TIMESTAMPTZ;
  v_scope_resolved_at TIMESTAMPTZ;
  v_scope_changed BOOLEAN;
  v_effective_status TEXT;
  v_dm_text TEXT;
  v_first_btn_label TEXT;
  v_first_btn_url TEXT;
  v_legacy_dest_url TEXT;
  v_pub_enabled BOOLEAN;
  v_pub_first TEXT;
  v_legacy_target public.ig_target_scope;
  v_legacy_match public.ig_match_mode;
  v_active_count INTEGER;
  v_ver_res JSONB;
  v_links_res JSONB;
  v_btn RECORD;
  v_btn_count INTEGER;
  v_priority INTEGER := LEAST(GREATEST(COALESCE(p_priority, 100), 1), 10000);
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_workspace_id IS NULL OR p_connection_id IS NULL OR v_name IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'VALIDATION_FAILED', 'message', 'workspace_id, channelId, and name are required.');
  END IF;

  IF v_trigger NOT IN ('COMMENT', 'MESSAGE') THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'VALIDATION_FAILED', 'message', 'Invalid triggerType.');
  END IF;
  IF v_post_scope NOT IN ('ANY', 'SPECIFIC', 'NEXT_POST', 'BUFFER_POST') THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'VALIDATION_FAILED', 'message', 'Invalid postScope.');
  END IF;
  IF v_match_mode NOT IN ('KEYWORDS', 'ANYTHING') THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'VALIDATION_FAILED', 'message', 'Invalid matchMode.');
  END IF;
  IF v_status NOT IN ('DRAFT', 'ACTIVE', 'PAUSED') THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'VALIDATION_FAILED', 'message', 'Invalid automation status.');
  END IF;

  SELECT id, status, instadm_paused
    INTO v_ws
    FROM public.workspaces
   WHERE id = p_workspace_id;
  IF NOT FOUND OR v_ws.status NOT IN ('active', 'past_due') OR COALESCE(v_ws.instadm_paused, FALSE) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'WORKSPACE_INACTIVE', 'message', 'Workspace is suspended, closed, or paused.');
  END IF;

  SELECT * INTO v_ent
    FROM public.workspace_entitlements
   WHERE workspace_id = p_workspace_id
   FOR UPDATE;

  SELECT * INTO v_conn
    FROM public.instagram_connections
   WHERE id = p_connection_id
     AND workspace_id = p_workspace_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'VALIDATION_FAILED', 'message', 'Connected Instagram account not found in workspace.');
  END IF;

  IF v_conn.provider_mode = 'live' THEN
    IF NOT FOUND OR v_ent.ig_state = 'locked' THEN
      RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'MODULE_LOCKED', 'message', 'Live Instagram automation is locked while portfolio pilot is active.');
    END IF;
  END IF;

  IF p_rule_id IS NOT NULL THEN
    SELECT * INTO v_existing
      FROM public.automation_rules
     WHERE id = p_rule_id
       AND workspace_id = p_workspace_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'NOT_FOUND', 'message', 'Automation not found.');
    END IF;
    v_effective_status := v_existing.status;
  ELSE
    IF v_status NOT IN ('DRAFT', 'ACTIVE') THEN
      v_status := 'DRAFT';
    END IF;
    v_effective_status := v_status;
  END IF;

  IF v_effective_status = 'ACTIVE' THEN
    IF v_conn.disconnected_at IS NOT NULL OR v_conn.status <> 'connected' THEN
      RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'CHANNEL_NEEDS_REAUTH', 'message', 'Reconnect the Instagram account before activating this automation.');
    END IF;
    IF v_conn.provider_mode = 'live' AND v_ent.automation_max_active_rules IS NOT NULL THEN
      SELECT pg_catalog.count(*)::INTEGER INTO v_active_count
        FROM public.automation_rules ar
        JOIN public.instagram_connections ic ON ic.id = ar.instagram_connection_id
       WHERE ar.workspace_id = p_workspace_id
         AND ic.provider_mode = 'live'
         AND (ar.status = 'ACTIVE' OR ar.is_enabled = TRUE)
         AND (p_rule_id IS NULL OR ar.id <> p_rule_id);
      IF v_active_count >= v_ent.automation_max_active_rules THEN
        RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'QUOTA_EXCEEDED', 'message', 'Active live automation rule limit reached.');
      END IF;
    END IF;
  END IF;

  IF v_trigger <> 'COMMENT' THEN
    v_post_scope := 'ANY';
  END IF;

  v_media_ids := CASE
    WHEN v_post_scope = 'SPECIFIC' THEN COALESCE(p_media_ids, ARRAY[]::TEXT[])
    ELSE ARRAY[]::TEXT[]
  END;
  v_buffer_post_id := CASE
    WHEN v_post_scope = 'BUFFER_POST' THEN NULLIF(pg_catalog.btrim(COALESCE(p_buffer_post_id, '')), '')
    ELSE NULL
  END;
  v_keywords := CASE
    WHEN v_match_mode = 'KEYWORDS' THEN COALESCE(p_keywords, ARRAY[]::TEXT[])
    ELSE ARRAY[]::TEXT[]
  END;

  v_dm_text := pg_catalog.btrim(COALESCE(p_response_config->'message'->>'text', ''));
  IF pg_catalog.char_length(v_dm_text) < 1 OR pg_catalog.char_length(v_dm_text) > 640 THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'VALIDATION_FAILED', 'message', 'Direct message text must be between 1 and 640 characters.');
  END IF;

  v_first_btn_label := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_response_config->'message'->'buttons'->0->>'label', '')), 40), '');
  v_first_btn_url := NULLIF(pg_catalog.btrim(COALESCE(p_response_config->'message'->'buttons'->0->>'url', '')), '');
  v_legacy_dest_url := CASE WHEN v_first_btn_url ~* '^https://' THEN v_first_btn_url ELSE NULL END;

  v_pub_enabled := (v_trigger = 'COMMENT') AND COALESCE((p_response_config->'publicReply'->>'enabled')::boolean, FALSE);
  v_pub_first := CASE
    WHEN v_pub_enabled THEN NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_response_config->'publicReply'->'variants'->>0, '')), 300), '')
    ELSE NULL
  END;

  v_legacy_target := CASE
    WHEN v_trigger = 'COMMENT' AND v_post_scope = 'SPECIFIC' THEN 'specific_media'::public.ig_target_scope
    ELSE 'all_eligible_posts'::public.ig_target_scope
  END;
  v_legacy_match := CASE
    WHEN v_match_mode = 'ANYTHING' THEN 'all_comments'::public.ig_match_mode
    ELSE 'keyword_list'::public.ig_match_mode
  END;

  IF p_rule_id IS NULL THEN
    v_armed_at := CASE WHEN v_effective_status = 'ACTIVE' AND v_post_scope = 'NEXT_POST' THEN v_now ELSE NULL END;
    v_scope_resolved_at := NULL;

    INSERT INTO public.automation_rules (
      workspace_id,
      instagram_connection_id,
      name,
      status,
      is_enabled,
      priority,
      target_scope,
      target_media_id,
      post_scope,
      target_media_ids,
      buffer_post_id,
      trigger_type,
      match_mode,
      conversa_match_mode,
      keywords,
      whole_word,
      once_per_contact,
      private_message_template,
      cta_button_label,
      destination_url,
      send_public_reply,
      public_reply_template,
      response_config,
      armed_at,
      scope_resolved_at,
      created_by,
      created_at,
      updated_at
    ) VALUES (
      p_workspace_id,
      p_connection_id,
      v_name,
      v_effective_status,
      (v_effective_status = 'ACTIVE'),
      v_priority,
      v_legacy_target,
      v_media_ids[1],
      v_post_scope,
      v_media_ids,
      v_buffer_post_id,
      v_trigger,
      v_legacy_match,
      v_match_mode,
      v_keywords,
      COALESCE(p_whole_word, TRUE),
      COALESCE(p_once_per_contact, TRUE),
      v_dm_text,
      v_first_btn_label,
      v_legacy_dest_url,
      v_pub_enabled,
      v_pub_first,
      COALESCE(p_response_config, '{}'::jsonb),
      v_armed_at,
      v_scope_resolved_at,
      p_actor_user_id,
      v_now,
      v_now
    )
    RETURNING * INTO v_rule;
  ELSE
    v_scope_changed :=
      (v_post_scope IS DISTINCT FROM v_existing.post_scope)
      OR (v_buffer_post_id IS DISTINCT FROM v_existing.buffer_post_id)
      OR (p_connection_id IS DISTINCT FROM v_existing.instagram_connection_id)
      OR (v_trigger IS DISTINCT FROM v_existing.trigger_type);

    IF v_scope_changed THEN
      v_scope_resolved_at := NULL;
      v_armed_at := CASE WHEN v_existing.status = 'ACTIVE' AND v_post_scope = 'NEXT_POST' THEN v_now ELSE NULL END;
    ELSE
      v_scope_resolved_at := v_existing.scope_resolved_at;
      v_armed_at := v_existing.armed_at;
      IF v_existing.scope_resolved_at IS NOT NULL THEN
        v_media_ids := v_existing.target_media_ids;
      END IF;
    END IF;

    UPDATE public.automation_rules
       SET instagram_connection_id = p_connection_id,
           name = v_name,
           priority = v_priority,
           target_scope = CASE
             WHEN v_scope_resolved_at IS NOT NULL THEN 'specific_media'::public.ig_target_scope
             ELSE v_legacy_target
           END,
           target_media_id = v_media_ids[1],
           post_scope = v_post_scope,
           target_media_ids = v_media_ids,
           buffer_post_id = v_buffer_post_id,
           trigger_type = v_trigger,
           match_mode = v_legacy_match,
           conversa_match_mode = v_match_mode,
           keywords = v_keywords,
           whole_word = COALESCE(p_whole_word, TRUE),
           once_per_contact = COALESCE(p_once_per_contact, TRUE),
           private_message_template = v_dm_text,
           cta_button_label = v_first_btn_label,
           destination_url = v_legacy_dest_url,
           send_public_reply = v_pub_enabled,
           public_reply_template = v_pub_first,
           response_config = COALESCE(p_response_config, '{}'::jsonb),
           armed_at = v_armed_at,
           scope_resolved_at = v_scope_resolved_at,
           updated_at = v_now
     WHERE id = p_rule_id
       AND workspace_id = p_workspace_id
     RETURNING * INTO v_rule;
  END IF;

  -- Sync tracked links cleanly while keeping existing button slugs stable across updates
  v_btn_count := CASE
    WHEN p_tracked_links IS NOT NULL AND pg_catalog.jsonb_typeof(p_tracked_links) = 'array'
      THEN pg_catalog.jsonb_array_length(p_tracked_links)
    ELSE 0
  END;

  DELETE FROM public.instadm_tracked_links
   WHERE rule_id = v_rule.id
     AND workspace_id = p_workspace_id
     AND position >= v_btn_count;

  IF v_btn_count > 0 THEN
    FOR v_btn IN
      SELECT
        (elem->>'position')::INTEGER AS pos,
        pg_catalog.btrim(elem->>'slug') AS slug,
        pg_catalog.left(pg_catalog.btrim(elem->>'label'), 40) AS label,
        pg_catalog.btrim(elem->>'destination_url') AS destination_url
      FROM pg_catalog.jsonb_array_elements(p_tracked_links) AS elem
      ORDER BY (elem->>'position')::INTEGER ASC
    LOOP
      INSERT INTO public.instadm_tracked_links (
        workspace_id, rule_id, position, slug, label, destination_url, created_at, updated_at
      ) VALUES (
        p_workspace_id, v_rule.id, v_btn.pos, v_btn.slug, v_btn.label, v_btn.destination_url, v_now, v_now
      )
      ON CONFLICT (rule_id, position) DO UPDATE SET
        label = EXCLUDED.label,
        destination_url = EXCLUDED.destination_url,
        updated_at = v_now;
    END LOOP;
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(tl) ORDER BY tl.position ASC), '[]'::jsonb)
    INTO v_links_res
    FROM public.instadm_tracked_links tl
   WHERE tl.rule_id = v_rule.id
     AND tl.workspace_id = p_workspace_id;

  v_ver_res := public.instadm_create_rule_version(v_rule.id, p_workspace_id, p_actor_user_id);

  -- Refresh v_rule after version bump
  SELECT * INTO v_rule FROM public.automation_rules WHERE id = v_rule.id;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata
  ) VALUES (
    p_workspace_id,
    p_actor_user_id,
    CASE WHEN p_rule_id IS NULL THEN 'automation.created' ELSE 'automation.updated' END,
    'automation',
    v_rule.id::text,
    jsonb_build_object(
      'connection_id', v_rule.instagram_connection_id,
      'trigger_type', v_rule.trigger_type,
      'post_scope', v_rule.post_scope,
      'status', v_rule.status,
      'rule_version', v_rule.rule_version
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'rule', pg_catalog.to_jsonb(v_rule),
    'tracked_links', v_links_res,
    'version', v_ver_res
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_save_automation_rule(
  UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, TEXT[], BOOLEAN, BOOLEAN, JSONB, JSONB, INTEGER
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_save_automation_rule(
  UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, TEXT[], BOOLEAN, BOOLEAN, JSONB, JSONB, INTEGER
) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_set_automation_rule_status(
  p_workspace_id UUID,
  p_actor_user_id UUID,
  p_rule_id UUID,
  p_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_status TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_status, '')));
  v_rule public.automation_rules%ROWTYPE;
  v_conn public.instagram_connections%ROWTYPE;
  v_ent RECORD;
  v_active_count INTEGER;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF v_status NOT IN ('ACTIVE', 'PAUSED') THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'VALIDATION_FAILED', 'message', 'Status must be ACTIVE or PAUSED.');
  END IF;

  SELECT * INTO v_rule
    FROM public.automation_rules
   WHERE id = p_rule_id
     AND workspace_id = p_workspace_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'NOT_FOUND', 'message', 'Automation not found.');
  END IF;

  IF v_status = 'ACTIVE' THEN
    SELECT * INTO v_conn
      FROM public.instagram_connections
     WHERE id = v_rule.instagram_connection_id
       AND workspace_id = p_workspace_id;

    IF NOT FOUND OR v_conn.disconnected_at IS NOT NULL OR v_conn.status <> 'connected' THEN
      RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'CHANNEL_NEEDS_REAUTH', 'message', 'Reconnect the Instagram account before activating this automation.');
    END IF;

    SELECT * INTO v_ent
      FROM public.workspace_entitlements
     WHERE workspace_id = p_workspace_id
     FOR UPDATE;

    IF v_conn.provider_mode = 'live' THEN
      IF NOT FOUND OR v_ent.ig_state = 'locked' THEN
        RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'MODULE_LOCKED', 'message', 'Live Instagram automation is locked.');
      END IF;
      IF v_ent.automation_max_active_rules IS NOT NULL THEN
        SELECT pg_catalog.count(*)::INTEGER INTO v_active_count
          FROM public.automation_rules ar
          JOIN public.instagram_connections ic ON ic.id = ar.instagram_connection_id
         WHERE ar.workspace_id = p_workspace_id
           AND ic.provider_mode = 'live'
           AND (ar.status = 'ACTIVE' OR ar.is_enabled = TRUE)
           AND ar.id <> v_rule.id;
        IF v_active_count >= v_ent.automation_max_active_rules THEN
          RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'QUOTA_EXCEEDED', 'message', 'Active live automation rule limit reached.');
        END IF;
      END IF;
    END IF;
  END IF;

  UPDATE public.automation_rules
     SET status = v_status,
         is_enabled = (v_status = 'ACTIVE'),
         armed_at = CASE
           WHEN v_status = 'ACTIVE' AND post_scope = 'NEXT_POST' AND armed_at IS NULL THEN v_now
           ELSE armed_at
         END,
         updated_at = v_now
   WHERE id = v_rule.id
   RETURNING * INTO v_rule;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata
  ) VALUES (
    p_workspace_id,
    p_actor_user_id,
    'automation.status_changed',
    'automation',
    v_rule.id::text,
    jsonb_build_object('status', v_status)
  );

  RETURN jsonb_build_object('ok', true, 'rule', pg_catalog.to_jsonb(v_rule));
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_set_automation_rule_status(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_set_automation_rule_status(UUID, UUID, UUID, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_duplicate_automation_rule(
  p_workspace_id UUID,
  p_actor_user_id UUID,
  p_source_rule_id UUID,
  p_new_slugs TEXT[] DEFAULT ARRAY[]::TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_src public.automation_rules%ROWTYPE;
  v_copy public.automation_rules%ROWTYPE;
  v_link RECORD;
  v_idx INTEGER := 0;
  v_slug TEXT;
  v_links_res JSONB;
  v_ver_res JSONB;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_src
    FROM public.automation_rules
   WHERE id = p_source_rule_id
     AND workspace_id = p_workspace_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'NOT_FOUND', 'message', 'Automation not found.');
  END IF;

  INSERT INTO public.automation_rules (
    workspace_id,
    instagram_connection_id,
    name,
    status,
    is_enabled,
    priority,
    target_scope,
    target_media_id,
    post_scope,
    target_media_ids,
    buffer_post_id,
    trigger_type,
    match_mode,
    conversa_match_mode,
    keywords,
    whole_word,
    once_per_contact,
    private_message_template,
    cta_button_label,
    destination_url,
    send_public_reply,
    public_reply_template,
    response_config,
    armed_at,
    scope_resolved_at,
    created_by,
    created_at,
    updated_at
  ) VALUES (
    v_src.workspace_id,
    v_src.instagram_connection_id,
    pg_catalog.left(v_src.name || ' (copy)', 80),
    'DRAFT',
    FALSE,
    v_src.priority,
    CASE WHEN v_src.trigger_type = 'COMMENT' AND v_src.post_scope = 'SPECIFIC' THEN 'specific_media'::public.ig_target_scope ELSE 'all_eligible_posts'::public.ig_target_scope END,
    CASE WHEN v_src.post_scope = 'SPECIFIC' THEN v_src.target_media_ids[1] ELSE NULL END,
    v_src.post_scope,
    CASE WHEN v_src.post_scope = 'SPECIFIC' THEN v_src.target_media_ids ELSE ARRAY[]::TEXT[] END,
    CASE WHEN v_src.post_scope = 'BUFFER_POST' THEN v_src.buffer_post_id ELSE NULL END,
    v_src.trigger_type,
    v_src.match_mode,
    v_src.conversa_match_mode,
    v_src.keywords,
    v_src.whole_word,
    v_src.once_per_contact,
    v_src.private_message_template,
    v_src.cta_button_label,
    v_src.destination_url,
    v_src.send_public_reply,
    v_src.public_reply_template,
    v_src.response_config,
    NULL,
    NULL,
    p_actor_user_id,
    v_now,
    v_now
  )
  RETURNING * INTO v_copy;

  FOR v_link IN
    SELECT *
      FROM public.instadm_tracked_links
     WHERE rule_id = v_src.id
       AND workspace_id = p_workspace_id
     ORDER BY position ASC
  LOOP
    v_idx := v_link.position + 1;
    v_slug := NULL;
    IF p_new_slugs IS NOT NULL AND pg_catalog.array_length(p_new_slugs, 1) >= v_idx THEN
      v_slug := NULLIF(pg_catalog.btrim(p_new_slugs[v_idx]), '');
    END IF;
    IF v_slug IS NULL OR v_slug !~ '^[A-Za-z0-9]{6,16}$' THEN
      v_slug := pg_catalog.left(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 9);
    END IF;

    INSERT INTO public.instadm_tracked_links (
      workspace_id, rule_id, position, slug, label, destination_url, created_at, updated_at
    ) VALUES (
      p_workspace_id, v_copy.id, v_link.position, v_slug, v_link.label, v_link.destination_url, v_now, v_now
    );
  END LOOP;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(tl) ORDER BY tl.position ASC), '[]'::jsonb)
    INTO v_links_res
    FROM public.instadm_tracked_links tl
   WHERE tl.rule_id = v_copy.id
     AND tl.workspace_id = p_workspace_id;

  v_ver_res := public.instadm_create_rule_version(v_copy.id, p_workspace_id, p_actor_user_id);
  SELECT * INTO v_copy FROM public.automation_rules WHERE id = v_copy.id;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata
  ) VALUES (
    p_workspace_id,
    p_actor_user_id,
    'automation.created',
    'automation',
    v_copy.id::text,
    jsonb_build_object('duplicated_from', v_src.id)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'rule', pg_catalog.to_jsonb(v_copy),
    'tracked_links', v_links_res,
    'version', v_ver_res
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_duplicate_automation_rule(UUID, UUID, UUID, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_duplicate_automation_rule(UUID, UUID, UUID, TEXT[]) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_delete_automation_rule(
  p_workspace_id UUID,
  p_actor_user_id UUID,
  p_rule_id UUID
)
RETURNS JSONB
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

  DELETE FROM public.automation_rules
   WHERE id = p_rule_id
     AND workspace_id = p_workspace_id
  RETURNING id INTO v_deleted;

  IF v_deleted IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'NOT_FOUND', 'message', 'Automation not found.');
  END IF;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id
  ) VALUES (
    p_workspace_id, p_actor_user_id, 'automation.deleted', 'automation', p_rule_id::text
  );

  RETURN jsonb_build_object('ok', true, 'deleted_id', v_deleted);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_delete_automation_rule(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_delete_automation_rule(UUID, UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_resolve_automation_scope(
  p_rule_id UUID,
  p_workspace_id UUID,
  p_media_id TEXT,
  p_actor_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_clean_media TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_media_id, '')), '');
  v_rule public.automation_rules%ROWTYPE;
  v_ver_res JSONB;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_rule_id IS NULL OR p_workspace_id IS NULL OR v_clean_media IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'bound', false, 'code', 'INVALID_INPUT');
  END IF;

  UPDATE public.automation_rules
     SET target_media_ids = ARRAY[v_clean_media],
         target_media_id = v_clean_media,
         target_scope = 'specific_media'::public.ig_target_scope,
         scope_resolved_at = v_now,
         updated_at = v_now
   WHERE id = p_rule_id
     AND workspace_id = p_workspace_id
     AND scope_resolved_at IS NULL
     AND post_scope IN ('NEXT_POST', 'BUFFER_POST')
   RETURNING * INTO v_rule;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'bound', false);
  END IF;

  v_ver_res := public.instadm_create_rule_version(v_rule.id, p_workspace_id, p_actor_user_id);

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata
  ) VALUES (
    p_workspace_id,
    p_actor_user_id,
    'automation.scope_resolved',
    'automation',
    v_rule.id::text,
    jsonb_build_object(
      'post_scope', v_rule.post_scope,
      'media_id', v_clean_media,
      'version', v_ver_res->'version_number'
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'bound', true,
    'rule_id', v_rule.id,
    'media_id', v_clean_media,
    'scope_resolved_at', v_now,
    'version', v_ver_res
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_resolve_automation_scope(UUID, UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_resolve_automation_scope(UUID, UUID, TEXT, UUID) TO service_role;

-- =============================================================================
-- 6. ENGINE DELIVERY ENQUEUE V2, POSTBACK CONTINUATION, CLAIM V3 & COMPLETION V2
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_enqueue_outbound_delivery_v2(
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
  p_trigger_text TEXT DEFAULT '',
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

  -- Check exact webhook/delivery duplicate before claiming once_per_contact slot
  IF EXISTS (SELECT 1 FROM public.instadm_deliveries WHERE dedup_key = p_dedup_key) THEN
    RETURN jsonb_build_object('ok', true, 'duplicate', true, 'skipped', false, 'code', 'DUPLICATE_DELIVERY');
  END IF;

  IF COALESCE(p_once_per_contact, TRUE) IS TRUE AND p_rule_id IS NOT NULL AND p_contact_id IS NOT NULL THEN
    INSERT INTO public.instadm_once_per_contact (
      rule_id, workspace_id, contact_id, delivery_id, created_at
    ) VALUES (
      p_rule_id, p_workspace_id, p_contact_id, NULL, v_now
    )
    ON CONFLICT (rule_id, contact_id) DO NOTHING
    RETURNING rule_id INTO v_claimed_rule;

    IF v_claimed_rule IS NULL THEN
      RETURN jsonb_build_object(
        'ok', true,
        'duplicate', false,
        'skipped', true,
        'reason', 'ONCE_PER_CONTACT'
      );
    END IF;
  END IF;

  INSERT INTO public.instadm_deliveries (
    workspace_id, connection_id, rule_id, rule_version_id, inbound_event_id,
    contact_id, contact_external_id, trigger_kind, external_event_id, dedup_key,
    stage, status, matched_keyword, trigger_text, rendered_payload,
    scheduled_at, created_at, updated_at
  ) VALUES (
    p_workspace_id, p_connection_id, p_rule_id, p_rule_version_id, p_inbound_event_id,
    p_contact_id, p_contact_external_id, p_trigger_kind, p_external_event_id, p_dedup_key,
    p_stage, 'QUEUED', p_matched_keyword, pg_catalog.left(COALESCE(p_trigger_text, ''), 2200),
    COALESCE(p_rendered_payload, '{}'::JSONB), v_sched, v_now, v_now
  )
  ON CONFLICT (dedup_key) DO NOTHING
  RETURNING id INTO v_delivery_id;

  IF v_delivery_id IS NULL THEN
    IF v_claimed_rule IS NOT NULL THEN
      DELETE FROM public.instadm_once_per_contact
       WHERE rule_id = p_rule_id
         AND contact_id = p_contact_id
         AND delivery_id IS NULL;
    END IF;
    RETURN jsonb_build_object('ok', true, 'duplicate', true, 'skipped', false, 'code', 'DUPLICATE_DELIVERY');
  END IF;

  IF v_claimed_rule IS NOT NULL THEN
    UPDATE public.instadm_once_per_contact
       SET delivery_id = v_delivery_id
     WHERE rule_id = p_rule_id
       AND contact_id = p_contact_id
       AND delivery_id IS NULL;
  END IF;

  INSERT INTO private_integrations.instadm_outbound_queue (
    delivery_id, workspace_id, connection_id, idempotency_key,
    job_kind, job_context, status, available_at, created_at, updated_at
  ) VALUES (
    v_delivery_id, p_workspace_id, p_connection_id, 'start:' || v_delivery_id::text,
    'start', '{}'::jsonb, 'ready', v_sched, v_now, v_now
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

REVOKE ALL ON FUNCTION public.instadm_enqueue_outbound_delivery_v2(
  UUID, UUID, UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, JSONB, TEXT, TIMESTAMPTZ
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_enqueue_outbound_delivery_v2(
  UUID, UUID, UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, JSONB, TEXT, TIMESTAMPTZ
) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_enqueue_outbound_postback(
  p_workspace_id UUID,
  p_connection_id UUID,
  p_delivery_id UUID,
  p_sender_external_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_deliv public.instadm_deliveries%ROWTYPE;
  v_idem TEXT;
  v_job_id UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_deliv
    FROM public.instadm_deliveries
   WHERE id = p_delivery_id
     AND workspace_id = p_workspace_id
     AND connection_id = p_connection_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_deliv.contact_external_id IS DISTINCT FROM p_sender_external_id
     OR v_deliv.status <> 'AWAITING_RESPONSE'
     OR v_deliv.stage NOT IN ('AWAITING_OPENING', 'AWAITING_FOLLOW') THEN
    RETURN jsonb_build_object('ok', false, 'enqueued', false, 'code', 'DELIVERY_NOT_AWAITING_RESPONSE');
  END IF;

  v_idem := 'tap:' || v_deliv.id::text || ':' || v_deliv.stage || ':' || v_deliv.follow_prompts::text;

  INSERT INTO private_integrations.instadm_outbound_queue (
    delivery_id, workspace_id, connection_id, idempotency_key,
    job_kind, job_context, status, available_at, created_at, updated_at
  ) VALUES (
    v_deliv.id,
    p_workspace_id,
    p_connection_id,
    v_idem,
    'postback',
    jsonb_build_object('stage', v_deliv.stage, 'follow_prompts', v_deliv.follow_prompts),
    'ready',
    v_now,
    v_now,
    v_now
  )
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id INTO v_job_id;

  RETURN jsonb_build_object(
    'ok', true,
    'enqueued', (v_job_id IS NOT NULL),
    'duplicate', (v_job_id IS NULL),
    'delivery_id', v_deliv.id,
    'job_id', v_job_id,
    'stage', v_deliv.stage,
    'follow_prompts', v_deliv.follow_prompts
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_enqueue_outbound_postback(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_enqueue_outbound_postback(UUID, UUID, UUID, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_claim_outbound_jobs_v3(
  p_worker_id TEXT,
  p_provider_mode TEXT,
  p_batch_size INTEGER DEFAULT 10,
  p_lease_seconds INTEGER DEFAULT 60,
  p_hostname TEXT DEFAULT NULL
)
RETURNS TABLE(
  id UUID,
  delivery_id UUID,
  workspace_id UUID,
  connection_id UUID,
  provider_mode TEXT,
  idempotency_key TEXT,
  job_kind TEXT,
  job_context JSONB,
  deferral_count INTEGER,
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

  IF p_provider_mode IS NULL OR p_provider_mode NOT IN ('sandbox', 'live') THEN
    RAISE EXCEPTION 'INVALID_PROVIDER_MODE: %', COALESCE(p_provider_mode, 'NULL') USING ERRCODE = '22023';
  END IF;

  PERFORM public.instadm_worker_heartbeat(p_worker_id, 'outbound', GREATEST(v_lease_secs, 90), p_hostname);

  RETURN QUERY
  WITH candidate AS (
    SELECT q.id
      FROM private_integrations.instadm_outbound_queue q
      JOIN public.instagram_connections conn ON conn.id = q.connection_id
     WHERE conn.provider_mode = p_provider_mode
       AND (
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
  ),
  mark_processing AS (
    UPDATE public.instadm_deliveries d
       SET status = 'PROCESSING',
           updated_at = v_now
     WHERE d.id IN (SELECT cl2.delivery_id FROM claimed cl2)
       AND d.status = 'QUEUED'
  )
  SELECT
    cl.id,
    cl.delivery_id,
    cl.workspace_id,
    cl.connection_id,
    conn.provider_mode,
    cl.idempotency_key,
    cl.job_kind,
    cl.job_context,
    cl.deferral_count,
    cl.attempt_count,
    cl.max_attempts,
    cl.lease_token,
    cl.fence_token,
    cl.available_at,
    cl.lease_expires_at
  FROM claimed cl
  JOIN public.instagram_connections conn ON conn.id = cl.connection_id;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_claim_outbound_jobs_v3(TEXT, TEXT, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_claim_outbound_jobs_v3(TEXT, TEXT, INTEGER, INTEGER, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_release_account_rate_slot(
  p_connection_id UUID,
  p_delivery_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_target_id BIGINT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT rw.id INTO v_target_id
    FROM private_integrations.instadm_rate_windows rw
   WHERE rw.connection_id = p_connection_id
     AND rw.window_expires_at > v_now
     AND (p_delivery_id IS NULL OR rw.delivery_id = p_delivery_id)
   ORDER BY rw.sent_at DESC, rw.id DESC
   LIMIT 1
   FOR UPDATE;

  IF v_target_id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'released', false);
  END IF;

  DELETE FROM private_integrations.instadm_rate_windows WHERE id = v_target_id;
  RETURN jsonb_build_object('ok', true, 'released', true, 'slot_id', v_target_id);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_release_account_rate_slot(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_release_account_rate_slot(UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_reschedule_outbound_rate_limited_v2(
  p_job_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_next_available_at TIMESTAMPTZ,
  p_max_deferrals INTEGER DEFAULT 6
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_next TIMESTAMPTZ := GREATEST(COALESCE(p_next_available_at, v_now + INTERVAL '60 seconds'), v_now + INTERVAL '1 second');
  v_max_def INTEGER := LEAST(GREATEST(COALESCE(p_max_deferrals, 6), 1), 20);
  v_row private_integrations.instadm_outbound_queue%ROWTYPE;
  v_deliv public.instadm_deliveries%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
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

  IF v_row.deferral_count >= v_max_def THEN
    UPDATE private_integrations.instadm_outbound_queue
       SET status = 'completed',
           last_error_code = 'RATE_LIMITED',
           last_error_message = 'Skipped after maximum hourly rate-limit deferrals.',
           completed_at = v_now,
           updated_at = v_now
     WHERE id = v_row.id;

    UPDATE public.instadm_deliveries
       SET status = 'SKIPPED',
           stage = 'COMPLETED',
           last_error_code = 'RATE_LIMITED',
           last_error_message = 'Hourly private reply rate limit exceeded maximum deferrals.',
           updated_at = v_now
     WHERE id = v_row.delivery_id
     RETURNING * INTO v_deliv;

    IF v_deliv.id IS NOT NULL AND v_deliv.rule_id IS NOT NULL AND v_deliv.contact_id IS NOT NULL THEN
      DELETE FROM public.instadm_once_per_contact
       WHERE rule_id = v_deliv.rule_id
         AND contact_id = v_deliv.contact_id
         AND delivery_id = v_deliv.id;
    END IF;

    RETURN jsonb_build_object(
      'ok', true,
      'skipped', true,
      'queue_status', 'completed',
      'delivery_status', 'SKIPPED',
      'deferral_count', v_row.deferral_count
    );
  END IF;

  UPDATE private_integrations.instadm_outbound_queue t
     SET status = 'delayed',
         available_at = v_next,
         attempt_count = GREATEST(0, t.attempt_count - 1),
         deferral_count = t.deferral_count + 1,
         lease_owner = NULL,
         lease_token = NULL,
         lease_expires_at = NULL,
         last_error_code = 'HOURLY_RATE_LIMIT_DELAYED',
         updated_at = v_now
   WHERE t.id = v_row.id;

  UPDATE public.instadm_deliveries d
     SET status = CASE WHEN d.status = 'PROCESSING' THEN 'QUEUED' ELSE d.status END,
         updated_at = v_now
   WHERE d.id = v_row.delivery_id;

  RETURN jsonb_build_object(
    'ok', true,
    'skipped', false,
    'queue_status', 'delayed',
    'deferral_count', v_row.deferral_count + 1,
    'available_at', v_next
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_reschedule_outbound_rate_limited_v2(UUID, TEXT, UUID, BIGINT, TIMESTAMPTZ, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_reschedule_outbound_rate_limited_v2(UUID, TEXT, UUID, BIGINT, TIMESTAMPTZ, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_finish_outbound_job_v2(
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
  p_retry_after_seconds INTEGER DEFAULT 30,
  p_increment_follow_prompts BOOLEAN DEFAULT FALSE,
  p_public_reply_sent_at TIMESTAMPTZ DEFAULT NULL,
  p_public_reply_error TEXT DEFAULT NULL,
  p_rendered_payload JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.instadm_outbound_queue%ROWTYPE;
  v_deliv public.instadm_deliveries%ROWTYPE;
  v_backoff INTEGER := LEAST(GREATEST(COALESCE(p_retry_after_seconds, 30), 1), 3600);
  v_next_queue_status TEXT;
  v_next_deliv_status TEXT;
  v_next_stage TEXT;
  v_restore_awaiting BOOLEAN := FALSE;
  v_release_once BOOLEAN := FALSE;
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

  SELECT * INTO v_deliv
    FROM public.instadm_deliveries
   WHERE id = v_row.delivery_id
   FOR UPDATE;

  IF p_outcome IN ('sent', 'awaiting_response', 'skipped', 'canceled') THEN
    v_next_queue_status := 'completed';
    v_next_deliv_status := COALESCE(p_delivery_status, CASE p_outcome
      WHEN 'sent' THEN 'SENT'
      WHEN 'awaiting_response' THEN 'AWAITING_RESPONSE'
      WHEN 'skipped' THEN 'SKIPPED'
      ELSE 'CANCELED'
    END);
    v_next_stage := COALESCE(p_delivery_stage, CASE p_outcome WHEN 'awaiting_response' THEN 'AWAITING_OPENING' ELSE 'COMPLETED' END);
    v_release_once := p_outcome IN ('skipped', 'canceled');

    UPDATE private_integrations.instadm_outbound_queue
       SET status = 'completed',
           completed_at = v_now,
           updated_at = v_now
     WHERE id = v_row.id;

    UPDATE public.instadm_deliveries
       SET status = v_next_deliv_status,
           stage = v_next_stage,
           follow_prompts = CASE WHEN COALESCE(p_increment_follow_prompts, FALSE) THEN follow_prompts + 1 ELSE follow_prompts END,
           provider_message_id = COALESCE(p_provider_message_id, provider_message_id),
           sent_at = CASE WHEN v_next_deliv_status = 'SENT' THEN COALESCE(sent_at, v_now) ELSE sent_at END,
           public_reply_sent_at = COALESCE(p_public_reply_sent_at, public_reply_sent_at),
           public_reply_error = CASE WHEN p_public_reply_error IS NOT NULL THEN pg_catalog.left(p_public_reply_error, 500) ELSE public_reply_error END,
           rendered_payload = COALESCE(p_rendered_payload, rendered_payload),
           last_error_code = CASE WHEN p_outcome IN ('skipped', 'canceled') THEN pg_catalog.left(COALESCE(p_error_code, ''), 120) ELSE NULL END,
           last_error_message = CASE WHEN p_outcome IN ('skipped', 'canceled') THEN pg_catalog.left(COALESCE(p_error_message, ''), 500) ELSE NULL END,
           attempt_count = attempt_count + 1,
           updated_at = v_now
     WHERE id = v_row.delivery_id;

    UPDATE private_integrations.instadm_worker_leases
       SET processed_count = processed_count + 1,
           last_heartbeat_at = v_now
     WHERE worker_id = p_worker_id;

  ELSIF p_outcome = 'outcome_unknown' THEN
    -- Never auto-retry uncertain Meta sends and never release once_per_contact!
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
           attempt_count = attempt_count + 1,
           updated_at = v_now
     WHERE id = v_row.delivery_id;

  ELSIF p_outcome = 'permanent_error' OR v_row.attempt_count >= v_row.max_attempts THEN
    v_next_queue_status := 'dead_letter';
    v_next_deliv_status := 'FAILED';
    v_release_once := TRUE;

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
           stage = 'COMPLETED',
           last_error_code = pg_catalog.left(COALESCE(p_error_code, 'PERMANENT_ERROR'), 120),
           last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
           failed_at = COALESCE(failed_at, v_now),
           attempt_count = attempt_count + 1,
           updated_at = v_now
     WHERE id = v_row.delivery_id;

  ELSE
    v_next_queue_status := 'delayed';
    v_restore_awaiting := (v_row.job_kind = 'postback' AND v_deliv.status = 'AWAITING_RESPONSE');
    v_next_deliv_status := CASE WHEN v_restore_awaiting THEN 'AWAITING_RESPONSE' ELSE 'QUEUED' END;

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
       SET status = v_next_deliv_status,
           last_error_code = pg_catalog.left(COALESCE(p_error_code, 'TRANSIENT_ERROR'), 120),
           last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
           attempt_count = attempt_count + 1,
           updated_at = v_now
     WHERE id = v_row.delivery_id;
  END IF;

  IF v_release_once AND v_deliv.id IS NOT NULL AND v_deliv.rule_id IS NOT NULL AND v_deliv.contact_id IS NOT NULL THEN
    DELETE FROM public.instadm_once_per_contact
     WHERE rule_id = v_deliv.rule_id
       AND contact_id = v_deliv.contact_id
       AND delivery_id = v_deliv.id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'queue_status', v_next_queue_status,
    'delivery_status', v_next_deliv_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_finish_outbound_job_v2(
  UUID, TEXT, UUID, BIGINT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, TIMESTAMPTZ, TEXT, JSONB
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_finish_outbound_job_v2(
  UUID, TEXT, UUID, BIGINT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, TIMESTAMPTZ, TEXT, JSONB
) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_record_delivery_action(
  p_delivery_id UUID,
  p_workspace_id UUID,
  p_action_kind TEXT,
  p_attempt_number INTEGER,
  p_idempotency_key TEXT,
  p_outcome TEXT,
  p_http_status INTEGER DEFAULT NULL,
  p_provider_message_id TEXT DEFAULT NULL,
  p_provider_error_code TEXT DEFAULT NULL,
  p_provider_error_subcode TEXT DEFAULT NULL,
  p_response_summary TEXT DEFAULT NULL,
  p_step_tag TEXT DEFAULT 'default',
  p_request_summary JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_id UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.instadm_delivery_actions (
    delivery_id, workspace_id, attempt_number, action_kind, idempotency_key,
    http_status, provider_message_id, provider_error_code, provider_error_subcode,
    outcome, response_summary, step_tag, request_summary, created_at, completed_at
  ) VALUES (
    p_delivery_id,
    p_workspace_id,
    GREATEST(1, COALESCE(p_attempt_number, 1)),
    p_action_kind,
    pg_catalog.left(pg_catalog.btrim(p_idempotency_key), 256),
    p_http_status,
    NULLIF(pg_catalog.btrim(COALESCE(p_provider_message_id, '')), ''),
    NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_provider_error_code, '')), 120), ''),
    NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_provider_error_subcode, '')), 120), ''),
    p_outcome,
    NULLIF(pg_catalog.left(COALESCE(p_response_summary, ''), 500), ''),
    COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_step_tag, '')), ''), 'default'),
    COALESCE(p_request_summary, '{}'::jsonb),
    v_now,
    CASE WHEN p_outcome = 'in_flight' THEN NULL ELSE v_now END
  )
  ON CONFLICT (delivery_id, action_kind, attempt_number) DO UPDATE SET
    outcome = EXCLUDED.outcome,
    http_status = COALESCE(EXCLUDED.http_status, public.instadm_delivery_actions.http_status),
    provider_message_id = COALESCE(EXCLUDED.provider_message_id, public.instadm_delivery_actions.provider_message_id),
    provider_error_code = COALESCE(EXCLUDED.provider_error_code, public.instadm_delivery_actions.provider_error_code),
    provider_error_subcode = COALESCE(EXCLUDED.provider_error_subcode, public.instadm_delivery_actions.provider_error_subcode),
    response_summary = COALESCE(EXCLUDED.response_summary, public.instadm_delivery_actions.response_summary),
    completed_at = CASE WHEN EXCLUDED.outcome = 'in_flight' THEN NULL ELSE v_now END
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('ok', true, 'action_id', v_id);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_record_delivery_action(
  UUID, UUID, TEXT, INTEGER, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_record_delivery_action(
  UUID, UUID, TEXT, INTEGER, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB
) TO service_role;

-- =============================================================================
-- 7. TRACKED LINK CLICK ATTRIBUTION & ANALYTICS RPCs
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_register_tracked_link_click(
  p_slug TEXT,
  p_delivery_id UUID DEFAULT NULL,
  p_visitor_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_clean_slug TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_slug, '')), '');
  v_link public.instadm_tracked_links%ROWTYPE;
  v_valid_delivery UUID := NULL;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF v_clean_slug IS NULL OR v_clean_slug !~ '^[A-Za-z0-9]{6,16}$' THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  SELECT * INTO v_link
    FROM public.instadm_tracked_links
   WHERE slug = v_clean_slug;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  IF p_delivery_id IS NOT NULL THEN
    SELECT d.id INTO v_valid_delivery
      FROM public.instadm_deliveries d
     WHERE d.id = p_delivery_id
       AND d.rule_id = v_link.rule_id
       AND d.workspace_id = v_link.workspace_id;
  END IF;

  INSERT INTO public.instadm_link_clicks (
    workspace_id, link_id, delivery_id, visitor_hash, clicked_at
  ) VALUES (
    v_link.workspace_id,
    v_link.id,
    v_valid_delivery,
    COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_visitor_hash, '')), ''), 'anon'),
    v_now
  );

  RETURN jsonb_build_object(
    'found', true,
    'link_id', v_link.id,
    'workspace_id', v_link.workspace_id,
    'rule_id', v_link.rule_id,
    'destination_url', v_link.destination_url,
    'attributed_delivery_id', v_valid_delivery
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_register_tracked_link_click(TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_register_tracked_link_click(TEXT, UUID, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_get_rule_stats(
  p_workspace_id UUID,
  p_rule_ids UUID[] DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_stats JSONB;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  WITH target_rules AS (
    SELECT ar.id
      FROM public.automation_rules ar
     WHERE ar.workspace_id = p_workspace_id
       AND (p_rule_ids IS NULL OR ar.id = ANY(p_rule_ids))
  ),
  deliv_counts AS (
    SELECT
      d.rule_id,
      pg_catalog.count(*)::INTEGER AS triggered,
      pg_catalog.count(*) FILTER (WHERE d.status = 'SENT')::INTEGER AS sent,
      pg_catalog.count(*) FILTER (WHERE d.status = 'FAILED')::INTEGER AS failed
    FROM public.instadm_deliveries d
    WHERE d.workspace_id = p_workspace_id
      AND d.rule_id IN (SELECT id FROM target_rules)
    GROUP BY d.rule_id
  ),
  click_counts AS (
    SELECT
      l.rule_id,
      pg_catalog.count(DISTINCT c.visitor_hash)::INTEGER AS clicks
    FROM public.instadm_link_clicks c
    JOIN public.instadm_tracked_links l ON l.id = c.link_id
    WHERE c.workspace_id = p_workspace_id
      AND l.rule_id IN (SELECT id FROM target_rules)
    GROUP BY l.rule_id
  )
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      jsonb_build_object(
        'rule_id', tr.id,
        'triggered', COALESCE(dc.triggered, 0),
        'sent', COALESCE(dc.sent, 0),
        'failed', COALESCE(dc.failed, 0),
        'clicks', COALESCE(cc.clicks, 0)
      )
    ),
    '[]'::jsonb
  )
  INTO v_stats
  FROM target_rules tr
  LEFT JOIN deliv_counts dc ON dc.rule_id = tr.id
  LEFT JOIN click_counts cc ON cc.rule_id = tr.id;

  RETURN jsonb_build_object('ok', true, 'stats', v_stats);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_rule_stats(UUID, UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_rule_stats(UUID, UUID[]) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_get_workspace_analytics(
  p_workspace_id UUID,
  p_provider_mode TEXT DEFAULT NULL,
  p_days INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_days INTEGER := LEAST(GREATEST(COALESCE(p_days, 30), 1), 90);
  v_from TIMESTAMPTZ := v_now - pg_catalog.make_interval(days => v_days);
  v_mode TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_provider_mode, '')), '');
  v_triggered INTEGER := 0;
  v_sent INTEGER := 0;
  v_failed INTEGER := 0;
  v_clicks INTEGER := 0;
  v_contacts INTEGER := 0;
  v_active_rules INTEGER := 0;
  v_channels INTEGER := 0;
  v_daily JSONB;
  v_top JSONB;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF v_mode IS NOT NULL AND v_mode NOT IN ('sandbox', 'live') THEN
    RAISE EXCEPTION 'Invalid p_provider_mode: %', v_mode USING ERRCODE = '22023';
  END IF;

  SELECT
    pg_catalog.count(*)::INTEGER,
    pg_catalog.count(*) FILTER (WHERE d.status = 'SENT')::INTEGER,
    pg_catalog.count(*) FILTER (WHERE d.status = 'FAILED')::INTEGER
    INTO v_triggered, v_sent, v_failed
    FROM public.instadm_deliveries d
    JOIN public.instagram_connections ic ON ic.id = d.connection_id
   WHERE d.workspace_id = p_workspace_id
     AND d.created_at >= v_from
     AND (v_mode IS NULL OR ic.provider_mode = v_mode);

  SELECT pg_catalog.count(DISTINCT c.visitor_hash)::INTEGER
    INTO v_clicks
    FROM public.instadm_link_clicks c
    JOIN public.instadm_tracked_links l ON l.id = c.link_id
    JOIN public.automation_rules ar ON ar.id = l.rule_id
    JOIN public.instagram_connections ic ON ic.id = ar.instagram_connection_id
   WHERE c.workspace_id = p_workspace_id
     AND c.clicked_at >= v_from
     AND (v_mode IS NULL OR ic.provider_mode = v_mode);

  SELECT pg_catalog.count(*)::INTEGER
    INTO v_contacts
    FROM public.instadm_contacts ct
    JOIN public.instagram_connections ic ON ic.id = ct.connection_id
   WHERE ct.workspace_id = p_workspace_id
     AND COALESCE(ct.last_interaction_at, ct.last_seen_at) >= v_from
     AND (v_mode IS NULL OR ic.provider_mode = v_mode);

  SELECT pg_catalog.count(*)::INTEGER
    INTO v_active_rules
    FROM public.automation_rules ar
    JOIN public.instagram_connections ic ON ic.id = ar.instagram_connection_id
   WHERE ar.workspace_id = p_workspace_id
     AND ar.status = 'ACTIVE'
     AND (v_mode IS NULL OR ic.provider_mode = v_mode);

  SELECT pg_catalog.count(*)::INTEGER
    INTO v_channels
    FROM public.instagram_connections ic
   WHERE ic.workspace_id = p_workspace_id
     AND ic.disconnected_at IS NULL
     AND ic.status <> 'not_connected'
     AND (v_mode IS NULL OR ic.provider_mode = v_mode);

  WITH days_seq AS (
    SELECT pg_catalog.generate_series(
      pg_catalog.date_trunc('day', v_now AT TIME ZONE 'UTC') - pg_catalog.make_interval(days => v_days - 1),
      pg_catalog.date_trunc('day', v_now AT TIME ZONE 'UTC'),
      INTERVAL '1 day'
    )::date AS day_utc
  ),
  deliv_daily AS (
    SELECT
      (d.created_at AT TIME ZONE 'UTC')::date AS day_utc,
      pg_catalog.count(*) FILTER (WHERE d.status = 'SENT')::INTEGER AS sent,
      pg_catalog.count(*) FILTER (WHERE d.status = 'FAILED')::INTEGER AS failed
    FROM public.instadm_deliveries d
    JOIN public.instagram_connections ic ON ic.id = d.connection_id
    WHERE d.workspace_id = p_workspace_id
      AND d.created_at >= v_from
      AND (v_mode IS NULL OR ic.provider_mode = v_mode)
    GROUP BY 1
  ),
  click_daily AS (
    SELECT
      (c.clicked_at AT TIME ZONE 'UTC')::date AS day_utc,
      pg_catalog.count(DISTINCT c.visitor_hash)::INTEGER AS clicks
    FROM public.instadm_link_clicks c
    JOIN public.instadm_tracked_links l ON l.id = c.link_id
    JOIN public.automation_rules ar ON ar.id = l.rule_id
    JOIN public.instagram_connections ic ON ic.id = ar.instagram_connection_id
    WHERE c.workspace_id = p_workspace_id
      AND c.clicked_at >= v_from
      AND (v_mode IS NULL OR ic.provider_mode = v_mode)
    GROUP BY 1
  )
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      jsonb_build_object(
        'date', pg_catalog.to_char(ds.day_utc, 'YYYY-MM-DD'),
        'sent', COALESCE(dd.sent, 0),
        'failed', COALESCE(dd.failed, 0),
        'clicks', COALESCE(cd.clicks, 0)
      )
      ORDER BY ds.day_utc ASC
    ),
    '[]'::jsonb
  )
  INTO v_daily
  FROM days_seq ds
  LEFT JOIN deliv_daily dd ON dd.day_utc = ds.day_utc
  LEFT JOIN click_daily cd ON cd.day_utc = ds.day_utc;

  WITH rule_agg AS (
    SELECT
      ar.id,
      ar.name,
      ar.created_at,
      (
        SELECT pg_catalog.count(*)::INTEGER
          FROM public.instadm_deliveries d
         WHERE d.rule_id = ar.id
           AND d.status = 'SENT'
           AND d.created_at >= v_from
      ) AS sent,
      (
        SELECT pg_catalog.count(DISTINCT c.visitor_hash)::INTEGER
          FROM public.instadm_link_clicks c
          JOIN public.instadm_tracked_links l ON l.id = c.link_id
         WHERE l.rule_id = ar.id
           AND c.clicked_at >= v_from
      ) AS clicks
    FROM public.automation_rules ar
    JOIN public.instagram_connections ic ON ic.id = ar.instagram_connection_id
    WHERE ar.workspace_id = p_workspace_id
      AND (v_mode IS NULL OR ic.provider_mode = v_mode)
    ORDER BY sent DESC, ar.created_at DESC
    LIMIT 5
  )
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      jsonb_build_object(
        'id', ra.id,
        'name', ra.name,
        'sent', ra.sent,
        'clicks', ra.clicks
      )
    ),
    '[]'::jsonb
  )
  INTO v_top
  FROM rule_agg ra;

  RETURN jsonb_build_object(
    'range', jsonb_build_object('from', v_from, 'to', v_now),
    'totals', jsonb_build_object(
      'triggered', v_triggered,
      'sent', v_sent,
      'failed', v_failed,
      'clicks', v_clicks,
      'contacts', v_contacts
    ),
    'activeAutomations', v_active_rules,
    'channels', v_channels,
    'daily', v_daily,
    'topAutomations', v_top
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_workspace_analytics(UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_workspace_analytics(UUID, TEXT, INTEGER) TO service_role;

-- =============================================================================
-- 8. BUFFER INTEGRATION CREDENTIAL & CACHE RPCs (PRIVATE SCHEMA ISOLATED)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_upsert_buffer_connection(
  p_workspace_id UUID,
  p_actor_user_id UUID,
  p_encrypted_api_key TEXT,
  p_key_version INTEGER DEFAULT 1,
  p_organization_id TEXT DEFAULT NULL,
  p_organization_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row public.instadm_buffer_integrations%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.instadm_buffer_integrations (
    workspace_id, organization_id, organization_name, connected_by, last_error, created_at, updated_at
  ) VALUES (
    p_workspace_id,
    NULLIF(pg_catalog.btrim(COALESCE(p_organization_id, '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(p_organization_name, '')), ''),
    p_actor_user_id,
    NULL,
    v_now,
    v_now
  )
  ON CONFLICT (workspace_id) DO UPDATE SET
    organization_id = EXCLUDED.organization_id,
    organization_name = EXCLUDED.organization_name,
    connected_by = p_actor_user_id,
    last_error = NULL,
    updated_at = v_now
  RETURNING * INTO v_row;

  INSERT INTO private_integrations.buffer_credentials (
    workspace_id, encrypted_api_key, key_version, updated_at
  ) VALUES (
    p_workspace_id, p_encrypted_api_key, GREATEST(1, COALESCE(p_key_version, 1)), v_now
  )
  ON CONFLICT (workspace_id) DO UPDATE SET
    encrypted_api_key = EXCLUDED.encrypted_api_key,
    key_version = EXCLUDED.key_version,
    updated_at = v_now;

  DELETE FROM private_integrations.buffer_api_cache WHERE workspace_id = p_workspace_id;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id
  ) VALUES (
    p_workspace_id, p_actor_user_id, 'buffer.connected', 'buffer_integration', p_workspace_id::text
  );

  RETURN jsonb_build_object('ok', true, 'integration', pg_catalog.to_jsonb(v_row));
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_upsert_buffer_connection(UUID, UUID, TEXT, INTEGER, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_upsert_buffer_connection(UUID, UUID, TEXT, INTEGER, TEXT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_get_buffer_credentials(
  p_workspace_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_int public.instadm_buffer_integrations%ROWTYPE;
  v_cred private_integrations.buffer_credentials%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_int FROM public.instadm_buffer_integrations WHERE workspace_id = p_workspace_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  SELECT * INTO v_cred FROM private_integrations.buffer_credentials WHERE workspace_id = p_workspace_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'integration', pg_catalog.to_jsonb(v_int),
    'encrypted_api_key', v_cred.encrypted_api_key,
    'key_version', v_cred.key_version
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_buffer_credentials(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_buffer_credentials(UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_update_buffer_selection(
  p_workspace_id UUID,
  p_organization_id TEXT,
  p_organization_name TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row public.instadm_buffer_integrations%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.instadm_buffer_integrations
     SET organization_id = pg_catalog.btrim(p_organization_id),
         organization_name = pg_catalog.btrim(p_organization_name),
         last_error = NULL,
         updated_at = v_now
   WHERE workspace_id = p_workspace_id
   RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'BUFFER_NOT_CONNECTED');
  END IF;

  DELETE FROM private_integrations.buffer_api_cache WHERE workspace_id = p_workspace_id;
  RETURN jsonb_build_object('ok', true, 'integration', pg_catalog.to_jsonb(v_row));
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_update_buffer_selection(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_update_buffer_selection(UUID, TEXT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_record_buffer_sync_status(
  p_workspace_id UUID,
  p_last_synced_at TIMESTAMPTZ DEFAULT NULL,
  p_last_error TEXT DEFAULT NULL,
  p_clear_error BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.instadm_buffer_integrations
     SET last_synced_at = COALESCE(p_last_synced_at, last_synced_at),
         last_error = CASE
           WHEN p_clear_error THEN NULL
           WHEN p_last_error IS NOT NULL THEN pg_catalog.left(p_last_error, 200)
           ELSE last_error
         END,
         updated_at = v_now
   WHERE workspace_id = p_workspace_id;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_record_buffer_sync_status(UUID, TIMESTAMPTZ, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_record_buffer_sync_status(UUID, TIMESTAMPTZ, TEXT, BOOLEAN) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_get_buffer_cache(
  p_workspace_id UUID,
  p_cache_key TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.buffer_api_cache%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.buffer_api_cache
   WHERE workspace_id = p_workspace_id
     AND cache_key = p_cache_key
     AND expires_at > v_now;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('hit', false);
  END IF;

  RETURN jsonb_build_object('hit', true, 'payload', v_row.payload);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_buffer_cache(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_buffer_cache(UUID, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_set_buffer_cache(
  p_workspace_id UUID,
  p_cache_key TEXT,
  p_payload JSONB,
  p_ttl_seconds INTEGER DEFAULT 120
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_ttl_seconds, 120), 5), 3600);
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO private_integrations.buffer_api_cache (
    workspace_id, cache_key, payload, expires_at, updated_at
  ) VALUES (
    p_workspace_id, p_cache_key, COALESCE(p_payload, '[]'::jsonb),
    v_now + pg_catalog.make_interval(secs => v_ttl::double precision), v_now
  )
  ON CONFLICT (workspace_id, cache_key) DO UPDATE SET
    payload = EXCLUDED.payload,
    expires_at = EXCLUDED.expires_at,
    updated_at = v_now;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_set_buffer_cache(UUID, TEXT, JSONB, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_set_buffer_cache(UUID, TEXT, JSONB, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_disconnect_buffer_connection(
  p_workspace_id UUID,
  p_actor_user_id UUID
)
RETURNS JSONB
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

  DELETE FROM public.instadm_buffer_integrations
   WHERE workspace_id = p_workspace_id
  RETURNING workspace_id INTO v_deleted;

  IF v_deleted IS NOT NULL THEN
    INSERT INTO public.instadm_audit_logs (
      workspace_id, actor_user_id, action, target_type, target_id
    ) VALUES (
      p_workspace_id, p_actor_user_id, 'buffer.disconnected', 'buffer_integration', p_workspace_id::text
    );
  END IF;

  RETURN jsonb_build_object('ok', true, 'disconnected', v_deleted IS NOT NULL);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_disconnect_buffer_connection(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_disconnect_buffer_connection(UUID, UUID) TO service_role;

COMMIT;
