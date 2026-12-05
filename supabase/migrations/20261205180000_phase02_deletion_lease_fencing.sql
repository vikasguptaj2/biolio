-- =============================================================================
-- BIOLIO PHASE 02 — DELETION LEASE RENEWAL & OWNERSHIP FENCING
-- File: supabase/migrations/20261205180000_phase02_deletion_lease_fencing.sql
--
-- Purpose & Scope:
--   Closes stale-worker lease expiry edge cases on long-running external API
--   calls during account closure:
--   - `update_account_deletion_progress` verifies active lease ownership and
--     non-expiry before writing a checkpoint, atomically extending `leaseExpiresAt`.
--   - `complete_account_deletion` verifies active lease ownership and
--     non-expiry before transitioning `data_requests` from `processing` to
--     `completed`, preventing an expired worker from overwriting a newer
--     worker's checkpoint or finalized state.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.update_account_deletion_progress(
  p_request_id uuid,
  p_lease_owner text,
  p_summary text,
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
  v_lease_secs integer;
  v_now timestamptz;
  v_new_exp timestamptz;
  v_new_exp_iso text;
  v_row record;
  v_prefix constant text := 'biolio_erasure_state:';
  v_cur_state jsonb := '{}'::jsonb;
  v_in_state jsonb := '{}'::jsonb;
  v_existing_owner text;
  v_existing_exp timestamptz;
  v_final_summary text;
BEGIN
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'Deletion request ID is required.' USING ERRCODE = '22023';
  END IF;

  v_owner := pg_catalog.btrim(COALESCE(p_lease_owner, ''));
  IF v_owner = '' OR pg_catalog.char_length(v_owner) > 128 THEN
    RAISE EXCEPTION 'Invalid deletion lease owner.' USING ERRCODE = '22023';
  END IF;

  IF p_summary IS NULL OR pg_catalog.char_length(p_summary) = 0 OR pg_catalog.char_length(p_summary) > 16000 THEN
    RAISE EXCEPTION 'Invalid deletion progress summary.' USING ERRCODE = '22023';
  END IF;

  v_lease_secs := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 10), 600);
  v_now := pg_catalog.clock_timestamp();
  v_new_exp := v_now + pg_catalog.make_interval(secs => v_lease_secs::double precision);
  v_new_exp_iso := pg_catalog.to_char(v_new_exp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');

  SELECT dr.id, dr.status, dr.completion_summary
    INTO v_row
    FROM public.data_requests dr
   WHERE dr.id = p_request_id
     AND dr.request_type = 'deletion'
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  IF v_row.status <> 'processing' THEN
    RETURN jsonb_build_object('ok', false, 'reason', v_row.status);
  END IF;

  IF v_row.completion_summary IS NOT NULL
     AND pg_catalog.left(v_row.completion_summary, pg_catalog.char_length(v_prefix)) = v_prefix THEN
    BEGIN
      v_cur_state := pg_catalog.substr(v_row.completion_summary, pg_catalog.char_length(v_prefix) + 1)::jsonb;
      IF pg_catalog.jsonb_typeof(v_cur_state) <> 'object' THEN
        v_cur_state := '{}'::jsonb;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_cur_state := '{}'::jsonb;
    END;
  END IF;

  v_existing_owner := NULLIF(v_cur_state->>'leaseOwner', '');
  IF v_existing_owner IS DISTINCT FROM v_owner THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lease_stolen');
  END IF;

  v_existing_exp := NULL;
  IF NULLIF(v_cur_state->>'leaseExpiresAt', '') IS NOT NULL THEN
    BEGIN
      v_existing_exp := (v_cur_state->>'leaseExpiresAt')::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      v_existing_exp := NULL;
    END;
  END IF;

  IF v_existing_exp IS NULL OR v_existing_exp <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lease_expired');
  END IF;

  IF pg_catalog.left(p_summary, pg_catalog.char_length(v_prefix)) = v_prefix THEN
    BEGIN
      v_in_state := pg_catalog.substr(p_summary, pg_catalog.char_length(v_prefix) + 1)::jsonb;
      IF pg_catalog.jsonb_typeof(v_in_state) <> 'object' THEN
        RAISE EXCEPTION 'Invalid checkpoint payload.' USING ERRCODE = '22023';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'Invalid checkpoint payload.' USING ERRCODE = '22023';
    END;
    v_in_state := v_in_state || jsonb_build_object(
      'leaseOwner', v_owner,
      'leaseExpiresAt', v_new_exp_iso
    );
    v_final_summary := v_prefix || v_in_state::text;
  ELSE
    v_final_summary := p_summary;
  END IF;

  UPDATE public.data_requests
     SET completion_summary = v_final_summary
   WHERE id = v_row.id;

  RETURN jsonb_build_object('ok', true, 'leaseExpiresAt', v_new_exp_iso);
END;
$$;

REVOKE ALL ON FUNCTION public.update_account_deletion_progress(uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_account_deletion_progress(uuid, text, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_account_deletion(
  p_request_id uuid,
  p_lease_owner text,
  p_requester_email text,
  p_summary text,
  p_completed_at timestamptz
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
  v_now timestamptz;
  v_row record;
  v_prefix constant text := 'biolio_erasure_state:';
  v_cur_state jsonb := '{}'::jsonb;
  v_existing_owner text;
  v_existing_exp timestamptz;
BEGIN
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'Deletion request ID is required.' USING ERRCODE = '22023';
  END IF;

  v_owner := pg_catalog.btrim(COALESCE(p_lease_owner, ''));
  IF v_owner = '' OR pg_catalog.char_length(v_owner) > 128 THEN
    RAISE EXCEPTION 'Invalid deletion lease owner.' USING ERRCODE = '22023';
  END IF;

  v_email := COALESCE(
    NULLIF(pg_catalog.btrim(COALESCE(p_requester_email, '')), ''),
    'deleted-' || p_request_id::text || '@deleted.biolio.invalid'
  );
  IF p_summary IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_summary)) = 0 THEN
    RAISE EXCEPTION 'Completion summary is required.' USING ERRCODE = '22023';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  SELECT dr.id, dr.status, dr.completion_summary
    INTO v_row
    FROM public.data_requests dr
   WHERE dr.id = p_request_id
     AND dr.request_type = 'deletion'
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  IF v_row.status = 'completed' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already_completed');
  END IF;

  IF v_row.status <> 'processing' THEN
    RETURN jsonb_build_object('ok', false, 'reason', v_row.status);
  END IF;

  IF v_row.completion_summary IS NOT NULL
     AND pg_catalog.left(v_row.completion_summary, pg_catalog.char_length(v_prefix)) = v_prefix THEN
    BEGIN
      v_cur_state := pg_catalog.substr(v_row.completion_summary, pg_catalog.char_length(v_prefix) + 1)::jsonb;
      IF pg_catalog.jsonb_typeof(v_cur_state) <> 'object' THEN
        v_cur_state := '{}'::jsonb;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_cur_state := '{}'::jsonb;
    END;
  END IF;

  v_existing_owner := NULLIF(v_cur_state->>'leaseOwner', '');
  IF v_existing_owner IS DISTINCT FROM v_owner THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lease_stolen');
  END IF;

  v_existing_exp := NULL;
  IF NULLIF(v_cur_state->>'leaseExpiresAt', '') IS NOT NULL THEN
    BEGIN
      v_existing_exp := (v_cur_state->>'leaseExpiresAt')::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      v_existing_exp := NULL;
    END;
  END IF;

  IF v_existing_exp IS NULL OR v_existing_exp <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lease_expired');
  END IF;

  UPDATE public.data_requests
     SET status = 'completed',
         completed_at = COALESCE(p_completed_at, v_now),
         requester_email = v_email,
         completion_summary = p_summary
   WHERE id = v_row.id;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.complete_account_deletion(uuid, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_account_deletion(uuid, text, text, text, timestamptz) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
