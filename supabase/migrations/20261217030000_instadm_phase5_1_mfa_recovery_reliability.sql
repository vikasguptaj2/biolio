-- =============================================================================
-- BIOLIO INSTADM PHASE 5.1 — MFA RECOVERY RELIABILITY & CONCURRENCY LOCKING
-- Forward-only migration (never alters prior applied migration files).
--
-- Scope:
-- 1. Track recovery execution stage (`idle` | `deleting_factors` |
--    `pending_finalize`) and `recovery_factors_cleared` on
--    `private_integrations.creator_security` so Auth factor cleanup and DB
--    finalization cannot drift silently.
-- 2. Add lease renewal (`instadm_renew_mfa_recovery_lease`) and
--    pending-finalize checkpoint (`instadm_mark_mfa_recovery_pending_finalize`)
--    RPCs, and harden `instadm_abort_mfa_recovery` so cleared-factor recoveries
--    are never discarded back to `mfa_enabled = true`.
-- 3. Enforce `FOR UPDATE` recovery-lock blocking across `instadm_activate_mfa`,
--    `instadm_regenerate_recovery_codes`, `instadm_disable_mfa`,
--    `instadm_consume_recovery_code`, and expose `recovery_in_progress` in
--    `instadm_get_creator_security`.
-- 4. Add interrupted-recovery reconciliation RPCs
--    (`instadm_list_interrupted_mfa_recoveries`, `instadm_reconcile_mfa_recovery`)
--    consumed by `/api/jobs/reconcile`.
-- =============================================================================

-- =============================================================================
-- 1. RECOVERY LIFECYCLE COLUMNS ON creator_security
-- =============================================================================
ALTER TABLE private_integrations.creator_security
  ADD COLUMN IF NOT EXISTS recovery_stage TEXT,
  ADD COLUMN IF NOT EXISTS recovery_factors_cleared BOOLEAN;

UPDATE private_integrations.creator_security
   SET recovery_stage = COALESCE(recovery_stage, 'idle'),
       recovery_factors_cleared = COALESCE(recovery_factors_cleared, FALSE)
 WHERE recovery_stage IS NULL
    OR recovery_factors_cleared IS NULL;

ALTER TABLE private_integrations.creator_security
  ALTER COLUMN recovery_stage SET DEFAULT 'idle',
  ALTER COLUMN recovery_stage SET NOT NULL,
  ALTER COLUMN recovery_factors_cleared SET DEFAULT FALSE,
  ALTER COLUMN recovery_factors_cleared SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'chk_creator_security_recovery_stage'
       AND conrelid = 'private_integrations.creator_security'::regclass
  ) THEN
    ALTER TABLE private_integrations.creator_security
      ADD CONSTRAINT chk_creator_security_recovery_stage
      CHECK (recovery_stage IN ('idle', 'deleting_factors', 'pending_finalize'));
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_creator_security_stalled_recovery
  ON private_integrations.creator_security (recovery_stage, recovery_lock_expires_at)
  WHERE recovery_lock_id IS NOT NULL;

-- =============================================================================
-- 2. RECOVERY LOCK PHASE RPCs (service_role only)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_get_creator_security(
  p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.creator_security%ROWTYPE;
  v_recovery_active BOOLEAN;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.creator_security
   WHERE user_id = p_user_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'mfa_enabled', false,
      'mfa_enabled_at', NULL,
      'remaining_recovery_codes', 0,
      'recovery_in_progress', false,
      'recovery_stage', 'idle'
    );
  END IF;

  v_recovery_active := (
    v_row.recovery_lock_id IS NOT NULL
    AND (
      v_row.recovery_stage = 'pending_finalize'
      OR (v_row.recovery_lock_expires_at IS NOT NULL AND v_row.recovery_lock_expires_at > v_now)
    )
  );

  RETURN jsonb_build_object(
    'mfa_enabled', v_row.mfa_enabled,
    'mfa_enabled_at', v_row.mfa_enabled_at,
    'remaining_recovery_codes', COALESCE(pg_catalog.cardinality(v_row.recovery_code_hashes), 0),
    'recovery_in_progress', COALESCE(v_recovery_active, FALSE),
    'recovery_stage', v_row.recovery_stage
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_creator_security(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_creator_security(UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_begin_mfa_recovery(
  p_user_id UUID,
  p_code_hashes TEXT[],
  p_lease_id UUID,
  p_ttl_seconds INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_ttl_seconds, 30), 5), 120);
  v_row private_integrations.creator_security%ROWTYPE;
  v_candidate TEXT;
  v_matched TEXT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL OR p_lease_id IS NULL OR p_code_hashes IS NULL OR pg_catalog.array_length(p_code_hashes, 1) IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_RECOVERY_INPUT');
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.creator_security
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND OR v_row.mfa_enabled IS DISTINCT FROM TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MFA_NOT_ENABLED');
  END IF;

  IF v_row.recovery_lock_id IS NOT NULL
     AND v_row.recovery_lock_expires_at IS NOT NULL
     AND v_row.recovery_lock_expires_at > v_now
     AND v_row.recovery_lock_id IS DISTINCT FROM p_lease_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MFA_RECOVERY_IN_PROGRESS');
  END IF;

  FOREACH v_candidate IN ARRAY p_code_hashes LOOP
    IF v_candidate IS NOT NULL AND v_candidate = ANY(v_row.recovery_code_hashes) THEN
      v_matched := v_candidate;
      EXIT;
    END IF;
  END LOOP;

  IF v_matched IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_RECOVERY_CODE');
  END IF;

  UPDATE private_integrations.creator_security
     SET recovery_lock_id = p_lease_id,
         recovery_lock_expires_at = v_now + pg_catalog.make_interval(secs => v_ttl::double precision),
         pending_recovery_code_hash = v_matched,
         recovery_stage = 'deleting_factors',
         recovery_factors_cleared = FALSE,
         updated_at = v_now
   WHERE user_id = p_user_id;

  RETURN jsonb_build_object('ok', true, 'matched_hash', v_matched);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_begin_mfa_recovery(UUID, TEXT[], UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_begin_mfa_recovery(UUID, TEXT[], UUID, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_renew_mfa_recovery_lease(
  p_user_id UUID,
  p_lease_id UUID,
  p_ttl_seconds INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_ttl_seconds, 30), 5), 120);
  v_new_exp TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_ttl::double precision);
  v_row private_integrations.creator_security%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL OR p_lease_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MFA_RECOVERY_LEASE_INVALID');
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.creator_security
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_row.mfa_enabled IS DISTINCT FROM TRUE
     OR v_row.recovery_lock_id IS DISTINCT FROM p_lease_id
     OR v_row.pending_recovery_code_hash IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MFA_RECOVERY_LEASE_INVALID');
  END IF;

  UPDATE private_integrations.creator_security
     SET recovery_lock_expires_at = GREATEST(COALESCE(recovery_lock_expires_at, v_now), v_new_exp),
         updated_at = v_now
   WHERE user_id = p_user_id;

  RETURN jsonb_build_object('ok', true, 'lease_expires_at', v_new_exp);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_renew_mfa_recovery_lease(UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_renew_mfa_recovery_lease(UUID, UUID, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_mark_mfa_recovery_pending_finalize(
  p_user_id UUID,
  p_lease_id UUID,
  p_code_hash TEXT,
  p_ttl_seconds INTEGER DEFAULT 60
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_ttl_seconds, 60), 10), 300);
  v_new_exp TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_ttl::double precision);
  v_row private_integrations.creator_security%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.creator_security
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_row.recovery_lock_id IS DISTINCT FROM p_lease_id
     OR v_row.pending_recovery_code_hash IS DISTINCT FROM p_code_hash THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MFA_RECOVERY_LEASE_INVALID');
  END IF;

  UPDATE private_integrations.creator_security
     SET recovery_stage = 'pending_finalize',
         recovery_factors_cleared = TRUE,
         recovery_lock_expires_at = GREATEST(COALESCE(recovery_lock_expires_at, v_now), v_new_exp),
         updated_at = v_now
   WHERE user_id = p_user_id;

  RETURN jsonb_build_object('ok', true, 'recovery_stage', 'pending_finalize');
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_mark_mfa_recovery_pending_finalize(UUID, UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_mark_mfa_recovery_pending_finalize(UUID, UUID, TEXT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_abort_mfa_recovery(
  p_user_id UUID,
  p_lease_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.creator_security%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.creator_security
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND OR v_row.recovery_lock_id IS DISTINCT FROM p_lease_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MFA_RECOVERY_LEASE_INVALID');
  END IF;

  IF v_row.recovery_factors_cleared IS TRUE OR v_row.recovery_stage = 'pending_finalize' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MFA_FACTORS_ALREADY_CLEARED');
  END IF;

  UPDATE private_integrations.creator_security
     SET recovery_lock_id = NULL,
         recovery_lock_expires_at = NULL,
         pending_recovery_code_hash = NULL,
         recovery_stage = 'idle',
         recovery_factors_cleared = FALSE,
         updated_at = v_now
   WHERE user_id = p_user_id;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_abort_mfa_recovery(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_abort_mfa_recovery(UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_finalize_mfa_recovery(
  p_user_id UUID,
  p_lease_id UUID,
  p_code_hash TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.creator_security%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.creator_security
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_row.recovery_lock_id IS DISTINCT FROM p_lease_id
     OR v_row.pending_recovery_code_hash IS DISTINCT FROM p_code_hash THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MFA_RECOVERY_LEASE_INVALID');
  END IF;

  UPDATE private_integrations.creator_security
     SET mfa_enabled = FALSE,
         encrypted_mfa_secret = NULL,
         recovery_code_hashes = ARRAY[]::TEXT[],
         mfa_disabled_at = v_now,
         recovery_lock_id = NULL,
         recovery_lock_expires_at = NULL,
         pending_recovery_code_hash = NULL,
         recovery_stage = 'idle',
         recovery_factors_cleared = FALSE,
         updated_at = v_now
   WHERE user_id = p_user_id;

  RETURN jsonb_build_object('ok', true, 'mfa_enabled', false);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_finalize_mfa_recovery(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_finalize_mfa_recovery(UUID, UUID, TEXT) TO service_role;

-- =============================================================================
-- 3. INTERRUPTED RECOVERY RECONCILIATION RPCs
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_list_interrupted_mfa_recoveries(
  p_limit INTEGER DEFAULT 50
)
RETURNS TABLE (
  user_id UUID,
  recovery_lock_id UUID,
  recovery_stage TEXT,
  recovery_factors_cleared BOOLEAN,
  recovery_lock_expires_at TIMESTAMPTZ,
  pending_recovery_code_hash TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT cs.user_id,
         cs.recovery_lock_id,
         cs.recovery_stage,
         cs.recovery_factors_cleared,
         cs.recovery_lock_expires_at,
         cs.pending_recovery_code_hash
    FROM private_integrations.creator_security cs
   WHERE cs.recovery_lock_id IS NOT NULL
     AND (
       cs.recovery_stage = 'pending_finalize'
       OR (cs.recovery_lock_expires_at IS NOT NULL AND cs.recovery_lock_expires_at <= v_now)
     )
   ORDER BY cs.updated_at ASC
   LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_list_interrupted_mfa_recoveries(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_list_interrupted_mfa_recoveries(INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_reconcile_mfa_recovery(
  p_user_id UUID,
  p_lease_id UUID,
  p_auth_factors_remaining BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.creator_security%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.creator_security
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND OR v_row.recovery_lock_id IS DISTINCT FROM p_lease_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MFA_RECOVERY_LEASE_INVALID');
  END IF;

  IF p_auth_factors_remaining IS FALSE THEN
    UPDATE private_integrations.creator_security
       SET mfa_enabled = FALSE,
           encrypted_mfa_secret = NULL,
           recovery_code_hashes = ARRAY[]::TEXT[],
           mfa_disabled_at = COALESCE(mfa_disabled_at, v_now),
           recovery_lock_id = NULL,
           recovery_lock_expires_at = NULL,
           pending_recovery_code_hash = NULL,
           recovery_stage = 'idle',
           recovery_factors_cleared = FALSE,
           updated_at = v_now
     WHERE user_id = p_user_id;

    RETURN jsonb_build_object('ok', true, 'action', 'finalized_mfa_disabled');
  END IF;

  IF v_row.recovery_stage = 'pending_finalize'
     OR (v_row.recovery_lock_expires_at IS NOT NULL AND v_row.recovery_lock_expires_at > v_now) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MFA_RECOVERY_IN_PROGRESS');
  END IF;

  UPDATE private_integrations.creator_security
     SET recovery_lock_id = NULL,
         recovery_lock_expires_at = NULL,
         pending_recovery_code_hash = NULL,
         recovery_stage = 'idle',
         recovery_factors_cleared = FALSE,
         updated_at = v_now
   WHERE user_id = p_user_id;

  RETURN jsonb_build_object('ok', true, 'action', 'cleared_expired_lock_preserved_codes');
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_reconcile_mfa_recovery(UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_reconcile_mfa_recovery(UUID, UUID, BOOLEAN) TO service_role;

-- =============================================================================
-- 4. CONCURRENT RECOVERY-LOCK GUARD ON MUTATING MFA LIFECYCLE RPCs
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_activate_mfa(
  p_user_id UUID,
  p_recovery_code_hashes TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_existing private_integrations.creator_security%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL OR p_recovery_code_hashes IS NULL OR pg_catalog.cardinality(p_recovery_code_hashes) < 1 THEN
    RAISE EXCEPTION 'Hashed recovery codes are required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_existing
    FROM private_integrations.creator_security
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF FOUND AND v_existing.recovery_lock_id IS NOT NULL AND (
    v_existing.recovery_stage = 'pending_finalize'
    OR (v_existing.recovery_lock_expires_at IS NOT NULL AND v_existing.recovery_lock_expires_at > v_now)
  ) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 409,
      'code', 'MFA_RECOVERY_IN_PROGRESS',
      'message', 'Two-factor recovery is currently in progress. Retry in a few seconds.'
    );
  END IF;

  INSERT INTO private_integrations.creator_security (
    user_id, mfa_enabled, mfa_enabled_at, recovery_code_hashes,
    recovery_lock_id, recovery_lock_expires_at, pending_recovery_code_hash,
    recovery_stage, recovery_factors_cleared, updated_at
  ) VALUES (
    p_user_id, TRUE, v_now, p_recovery_code_hashes,
    NULL, NULL, NULL,
    'idle', FALSE, v_now
  )
  ON CONFLICT (user_id) DO UPDATE
    SET mfa_enabled = TRUE,
        mfa_enabled_at = COALESCE(private_integrations.creator_security.mfa_enabled_at, v_now),
        recovery_code_hashes = EXCLUDED.recovery_code_hashes,
        recovery_lock_id = NULL,
        recovery_lock_expires_at = NULL,
        pending_recovery_code_hash = NULL,
        recovery_stage = 'idle',
        recovery_factors_cleared = FALSE,
        updated_at = v_now;

  RETURN jsonb_build_object(
    'ok', true,
    'mfa_enabled_at', v_now,
    'remaining_recovery_codes', pg_catalog.cardinality(p_recovery_code_hashes)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_activate_mfa(UUID, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_activate_mfa(UUID, TEXT[]) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_consume_recovery_code(
  p_user_id UUID,
  p_code_hash TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_uid UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL OR p_code_hash IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_code_hash)) < 32 THEN
    RETURN FALSE;
  END IF;

  UPDATE private_integrations.creator_security
     SET recovery_code_hashes = pg_catalog.array_remove(recovery_code_hashes, p_code_hash),
         updated_at = v_now
   WHERE user_id = p_user_id
     AND mfa_enabled = TRUE
     AND p_code_hash = ANY(recovery_code_hashes)
     AND (
       recovery_lock_id IS NULL
       OR (
         recovery_stage <> 'pending_finalize'
         AND (recovery_lock_expires_at IS NULL OR recovery_lock_expires_at <= v_now)
       )
     )
  RETURNING user_id INTO v_uid;

  RETURN v_uid IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_consume_recovery_code(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_consume_recovery_code(UUID, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_regenerate_recovery_codes(
  p_user_id UUID,
  p_recovery_code_hashes TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.creator_security%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_recovery_code_hashes IS NULL OR pg_catalog.cardinality(p_recovery_code_hashes) < 1 THEN
    RAISE EXCEPTION 'Hashed recovery codes are required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.creator_security
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND OR v_row.mfa_enabled IS DISTINCT FROM TRUE THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'MFA_NOT_ENABLED');
  END IF;

  IF v_row.recovery_lock_id IS NOT NULL AND (
    v_row.recovery_stage = 'pending_finalize'
    OR (v_row.recovery_lock_expires_at IS NOT NULL AND v_row.recovery_lock_expires_at > v_now)
  ) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 409,
      'code', 'MFA_RECOVERY_IN_PROGRESS',
      'message', 'Two-factor recovery is currently in progress. Retry in a few seconds.'
    );
  END IF;

  UPDATE private_integrations.creator_security
     SET recovery_code_hashes = p_recovery_code_hashes,
         updated_at = v_now
   WHERE user_id = p_user_id;

  RETURN jsonb_build_object('ok', true, 'remaining_recovery_codes', pg_catalog.cardinality(p_recovery_code_hashes));
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_regenerate_recovery_codes(UUID, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_regenerate_recovery_codes(UUID, TEXT[]) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_disable_mfa(
  p_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.creator_security%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.creator_security
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF v_row.recovery_lock_id IS NOT NULL AND (
    v_row.recovery_stage = 'pending_finalize'
    OR (v_row.recovery_lock_expires_at IS NOT NULL AND v_row.recovery_lock_expires_at > v_now)
  ) THEN
    RETURN FALSE;
  END IF;

  UPDATE private_integrations.creator_security
     SET mfa_enabled = FALSE,
         mfa_enabled_at = NULL,
         mfa_disabled_at = v_now,
         encrypted_mfa_secret = NULL,
         recovery_code_hashes = ARRAY[]::TEXT[],
         recovery_lock_id = NULL,
         recovery_lock_expires_at = NULL,
         pending_recovery_code_hash = NULL,
         recovery_stage = 'idle',
         recovery_factors_cleared = FALSE,
         updated_at = v_now
   WHERE user_id = p_user_id;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_disable_mfa(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_disable_mfa(UUID) TO service_role;
