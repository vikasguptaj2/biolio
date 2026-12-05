-- =============================================================================
-- BIOLIO PHASE 02 — RATE LIMITER, CATALOG RLS & ERASURE LEASE HARDENING
-- File: supabase/migrations/20261205120000_phase02_auth_and_catalog_hardening.sql
--
-- Purpose & Scope:
--   - Task 01: Establish reproducible public.rate_limits table + RLS lockdown +
--              public.consume_rate_limit(text, integer, integer) RPC missing
--              from clean local resets (v0 Linksy baseline drift).
--   - Task 03: Separate anonymous/authenticated public-read RLS policies from
--              authenticated admin-read policies on public.billing_plans (and
--              public.platform_settings) so anon queries never invoke
--              public.has_admin_permission(...) (which rejects PUBLIC/anon).
--   - Task 06: Enforce at most one active deletion request per workspace/user
--              and add atomic DB lease coordination RPCs
--              (claim_or_create_account_deletion / release_account_deletion_lease).
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. TASK 01 — REPRODUCIBLE RATE LIMITING TABLE, RLS & ATOMIC RPC
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.rate_limits (
  bucket_key TEXT PRIMARY KEY,
  hit_count INTEGER NOT NULL DEFAULT 1 CHECK (hit_count >= 0),
  reset_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_reset_at
  ON public.rate_limits (reset_at);

ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON TABLE public.rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.rate_limits TO service_role;

DO $$
DECLARE
  v_pol TEXT;
BEGIN
  FOR v_pol IN
    SELECT policyname
      FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename = 'rate_limits'
       AND policyname <> 'deny_all_client_access'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.rate_limits;', v_pol);
  END LOOP;
END $$;

DROP POLICY IF EXISTS "deny_all_client_access" ON public.rate_limits;
CREATE POLICY "deny_all_client_access"
  ON public.rate_limits
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- Drop prior overload cleanly in case an unversioned v0 baseline declared
-- different parameter names for (text, integer, integer).
DROP FUNCTION IF EXISTS public.consume_rate_limit(text, integer, integer);

CREATE OR REPLACE FUNCTION public.consume_rate_limit(
  p_bucket_key text,
  p_window_seconds integer,
  p_max_hits integer
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_key text;
  v_now timestamptz;
  v_reset_at timestamptz;
  v_hits integer;
BEGIN
  v_key := pg_catalog.btrim(COALESCE(p_bucket_key, ''));
  IF v_key = '' OR pg_catalog.char_length(v_key) > 256 THEN
    RAISE EXCEPTION 'Invalid rate limit bucket key.' USING ERRCODE = '22023';
  END IF;

  IF p_window_seconds IS NULL OR p_window_seconds < 1 OR p_window_seconds > 86400 THEN
    RAISE EXCEPTION 'Invalid rate limit window seconds.' USING ERRCODE = '22023';
  END IF;

  IF p_max_hits IS NULL OR p_max_hits < 1 OR p_max_hits > 10000 THEN
    RAISE EXCEPTION 'Invalid rate limit max hits.' USING ERRCODE = '22023';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_reset_at := v_now + pg_catalog.make_interval(secs => p_window_seconds::double precision);

  INSERT INTO public.rate_limits AS rl (bucket_key, hit_count, reset_at)
  VALUES (v_key, 1, v_reset_at)
  ON CONFLICT (bucket_key) DO UPDATE
    SET hit_count = CASE
          WHEN rl.reset_at <= v_now THEN 1
          ELSE rl.hit_count + 1
        END,
        reset_at = CASE
          WHEN rl.reset_at <= v_now THEN v_reset_at
          ELSE rl.reset_at
        END
  RETURNING rl.hit_count INTO v_hits;

  RETURN v_hits <= p_max_hits;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(text, integer, integer) TO service_role;

-- =============================================================================
-- 2. TASK 03 — SEPARATE PUBLIC vs ADMIN READ RLS ON BILLING PLANS & SETTINGS
-- =============================================================================
-- Keep public.has_admin_permission(text) strictly restricted away from anon/PUBLIC.
REVOKE ALL ON FUNCTION public.has_admin_permission(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_admin_permission(text) TO authenticated, service_role;

DO $$
DECLARE
  v_pol TEXT;
BEGIN
  FOR v_pol IN
    SELECT policyname
      FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename = 'billing_plans'
       AND cmd = 'SELECT'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.billing_plans;', v_pol);
  END LOOP;
END $$;

REVOKE ALL PRIVILEGES ON TABLE public.billing_plans FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.billing_plans TO anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.billing_plans TO service_role;

CREATE POLICY "public_read_active_plans"
  ON public.billing_plans
  FOR SELECT
  TO anon, authenticated
  USING (is_active_for_sale = true AND effective_from <= pg_catalog.now());

CREATE POLICY "admin_read_all_plans"
  ON public.billing_plans
  FOR SELECT
  TO authenticated
  USING (public.has_admin_permission('plans.manage'));

-- Also separate public vs admin SELECT on platform_settings so anon queries
-- do not trigger has_admin_permission('settings.manage') when non-public rows exist.
DROP POLICY IF EXISTS "public_or_admin_read_settings" ON public.platform_settings;
DROP POLICY IF EXISTS "public_read_settings" ON public.platform_settings;
DROP POLICY IF EXISTS "admin_read_settings" ON public.platform_settings;

CREATE POLICY "public_read_settings"
  ON public.platform_settings
  FOR SELECT
  TO anon, authenticated
  USING (is_public_readable = true);

CREATE POLICY "admin_read_settings"
  ON public.platform_settings
  FOR SELECT
  TO authenticated
  USING (public.has_admin_permission('settings.manage'));

-- =============================================================================
-- 3. TASK 06 — ATOMIC ACCOUNT DELETION REQUEST UNICITY & LEASE COORDINATION
-- =============================================================================
CREATE UNIQUE INDEX IF NOT EXISTS uidx_data_requests_one_active_deletion
  ON public.data_requests (user_id, workspace_id, request_type)
  WHERE request_type = 'deletion'
    AND status IN ('pending_verification', 'verified', 'processing', 'legal_hold')
    AND user_id IS NOT NULL
    AND workspace_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.claim_or_create_account_deletion(
  p_user_id uuid,
  p_workspace_id uuid,
  p_requester_email text,
  p_lease_owner text,
  p_lease_seconds integer DEFAULT 60
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_owner text;
  v_email text;
  v_lease_secs integer;
  v_now timestamptz;
  v_exp timestamptz;
  v_exp_iso text;
  v_row record;
  v_prefix constant text := 'biolio_erasure_state:';
  v_default_state constant jsonb := '{"version":1,"auditLogged":false,"igRevoked":false,"rulesDisabled":false,"bioUnpublished":false,"workspaceClosed":false,"profileAnonymized":false,"authDisabled":false}'::jsonb;
  v_state jsonb := '{}'::jsonb;
  v_existing_owner text;
  v_existing_exp timestamptz;
  v_summary text;
  v_new_id uuid;
BEGIN
  IF p_user_id IS NULL OR p_workspace_id IS NULL THEN
    RAISE EXCEPTION 'User ID and workspace ID are required.' USING ERRCODE = '22023';
  END IF;

  v_owner := pg_catalog.btrim(COALESCE(p_lease_owner, ''));
  IF v_owner = '' OR pg_catalog.char_length(v_owner) > 128 THEN
    RAISE EXCEPTION 'Invalid deletion lease owner.' USING ERRCODE = '22023';
  END IF;

  v_email := COALESCE(
    NULLIF(pg_catalog.btrim(COALESCE(p_requester_email, '')), ''),
    'deleted-' || p_user_id::text || '@deleted.biolio.invalid'
  );
  v_lease_secs := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 10), 600);
  v_now := pg_catalog.clock_timestamp();
  v_exp := v_now + pg_catalog.make_interval(secs => v_lease_secs::double precision);
  v_exp_iso := pg_catalog.to_char(v_exp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('biolio_account_deletion'),
    pg_catalog.hashtext(p_user_id::text || ':' || p_workspace_id::text)
  );

  SELECT dr.id, dr.status, dr.completion_summary
    INTO v_row
    FROM public.data_requests dr
   WHERE dr.user_id = p_user_id
     AND dr.workspace_id = p_workspace_id
     AND dr.request_type = 'deletion'
   ORDER BY dr.created_at DESC
   LIMIT 1
   FOR UPDATE;

  IF FOUND THEN
    IF v_row.status = 'legal_hold' THEN
      RETURN jsonb_build_object(
        'outcome', 'legal_hold',
        'requestId', v_row.id,
        'completionSummary', v_row.completion_summary
      );
    END IF;

    IF v_row.status = 'completed' THEN
      RETURN jsonb_build_object(
        'outcome', 'completed',
        'requestId', v_row.id,
        'completionSummary', v_row.completion_summary
      );
    END IF;

    IF v_row.status IN ('pending_verification', 'verified', 'processing') THEN
      IF v_row.completion_summary IS NOT NULL
         AND pg_catalog.left(v_row.completion_summary, pg_catalog.char_length(v_prefix)) = v_prefix THEN
        BEGIN
          v_state := pg_catalog.substr(v_row.completion_summary, pg_catalog.char_length(v_prefix) + 1)::jsonb;
          IF jsonb_typeof(v_state) <> 'object' THEN
            v_state := '{}'::jsonb;
          END IF;
        EXCEPTION WHEN OTHERS THEN
          v_state := '{}'::jsonb;
        END;
      END IF;

      v_existing_owner := NULLIF(v_state->>'leaseOwner', '');
      v_existing_exp := NULL;
      IF NULLIF(v_state->>'leaseExpiresAt', '') IS NOT NULL THEN
        BEGIN
          v_existing_exp := (v_state->>'leaseExpiresAt')::timestamptz;
        EXCEPTION WHEN OTHERS THEN
          v_existing_exp := NULL;
        END;
      END IF;

      IF v_existing_owner IS NOT NULL
         AND v_existing_owner <> v_owner
         AND v_existing_exp IS NOT NULL
         AND v_existing_exp > v_now THEN
        RETURN jsonb_build_object(
          'outcome', 'in_progress',
          'requestId', v_row.id,
          'completionSummary', v_row.completion_summary
        );
      END IF;

      v_state := v_default_state || v_state || jsonb_build_object(
        'leaseOwner', v_owner,
        'leaseExpiresAt', v_exp_iso
      );
      v_summary := v_prefix || v_state::text;

      UPDATE public.data_requests
         SET status = 'processing',
             completion_summary = v_summary
       WHERE id = v_row.id;

      RETURN jsonb_build_object(
        'outcome', 'claimed',
        'requestId', v_row.id,
        'completionSummary', v_summary
      );
    END IF;
  END IF;

  v_state := v_default_state || jsonb_build_object(
    'leaseOwner', v_owner,
    'leaseExpiresAt', v_exp_iso
  );
  v_summary := v_prefix || v_state::text;

  INSERT INTO public.data_requests (
    user_id,
    workspace_id,
    requester_email,
    request_type,
    status,
    completion_summary
  ) VALUES (
    p_user_id,
    p_workspace_id,
    v_email,
    'deletion',
    'processing',
    v_summary
  )
  RETURNING id INTO v_new_id;

  RETURN jsonb_build_object(
    'outcome', 'claimed',
    'requestId', v_new_id,
    'completionSummary', v_summary
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_or_create_account_deletion(uuid, uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_or_create_account_deletion(uuid, uuid, text, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.release_account_deletion_lease(
  p_request_id uuid,
  p_lease_owner text
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_owner text;
  v_row record;
  v_prefix constant text := 'biolio_erasure_state:';
  v_state jsonb;
BEGIN
  IF p_request_id IS NULL THEN
    RETURN;
  END IF;

  v_owner := pg_catalog.btrim(COALESCE(p_lease_owner, ''));
  IF v_owner = '' THEN
    RETURN;
  END IF;

  SELECT dr.id, dr.status, dr.completion_summary
    INTO v_row
    FROM public.data_requests dr
   WHERE dr.id = p_request_id
     AND dr.request_type = 'deletion'
   FOR UPDATE;

  IF NOT FOUND OR v_row.status <> 'processing' THEN
    RETURN;
  END IF;

  IF v_row.completion_summary IS NULL
     OR pg_catalog.left(v_row.completion_summary, pg_catalog.char_length(v_prefix)) <> v_prefix THEN
    RETURN;
  END IF;

  BEGIN
    v_state := pg_catalog.substr(v_row.completion_summary, pg_catalog.char_length(v_prefix) + 1)::jsonb;
    IF jsonb_typeof(v_state) <> 'object' THEN
      RETURN;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RETURN;
  END;

  IF v_state->>'leaseOwner' = v_owner THEN
    v_state := (v_state - 'leaseOwner') - 'leaseExpiresAt';
    UPDATE public.data_requests
       SET completion_summary = v_prefix || v_state::text
     WHERE id = v_row.id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.release_account_deletion_lease(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_account_deletion_lease(uuid, text) TO service_role;

-- =============================================================================
-- 4. SCHEMA PARITY — ALIGN public.payments.receipt_number WITH EXPORT & TYPES
-- =============================================================================
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS receipt_number TEXT;

NOTIFY pgrst, 'reload schema';

COMMIT;
