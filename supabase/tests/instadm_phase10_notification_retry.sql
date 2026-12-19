-- =============================================================================
-- BIOLIO INSTADM PHASE 10.8 SQL FIXTURE — NOTIFICATION RETRY & UNCERTAIN LEASE
-- File: supabase/tests/instadm_phase10_notification_retry.sql
-- =============================================================================

BEGIN;

SELECT set_config('test.p10n_stamp', pg_catalog.replace(pg_catalog.gen_random_uuid()::TEXT, '-', ''), true);

DO $$
DECLARE
  v_stamp TEXT := current_setting('test.p10n_stamp');
  v_owner UUID := pg_catalog.gen_random_uuid();
  v_ws UUID := pg_catalog.gen_random_uuid();
  v_key_retry TEXT := 'token_expiring:p10n:' || v_stamp;
  v_key_exp TEXT := 'reauth_required:p10n:' || v_stamp;
  v_res JSONB;
  v_deliv_id UUID;
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
  VALUES (v_owner, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p10n-' || v_stamp || '@biolio.invalid', 'x', NOW(), NOW(), NOW());

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES (v_owner, 'p10n-' || v_stamp || '@biolio.invalid', 'P10N Owner', 'active')
  ON CONFLICT (id) DO UPDATE SET account_status = 'active';

  INSERT INTO public.workspaces (id, name, owner_id, slug, status)
  VALUES (v_ws, 'P10N WS', v_owner, 'p10n-' || pg_catalog.substr(v_stamp, 1, 10), 'active');

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES (v_ws, v_owner, 'owner', 'active')
  ON CONFLICT DO NOTHING;

  -- 1. First claim -> active lease blocks duplicate -> failed allows bounded retry up to max_attempts=3
  v_res := public.instadm_claim_notification_delivery(v_ws, 'token_expiring', v_key_retry, 'en', repeat('a', 64), v_owner, NULL, '{}'::jsonb);
  IF (v_res->>'claimed')::boolean IS NOT TRUE OR (v_res->>'attempt_count')::int <> 1 THEN
    RAISE EXCEPTION 'Expected initial claim attempt=1: %', v_res;
  END IF;
  v_deliv_id := (v_res->>'delivery_id')::uuid;

  v_res := public.instadm_claim_notification_delivery(v_ws, 'token_expiring', v_key_retry, 'en', repeat('a', 64), v_owner, NULL, '{}'::jsonb);
  IF (v_res->>'claimed')::boolean IS NOT FALSE OR v_res->>'reason' <> 'duplicate_dedup_key' THEN
    RAISE EXCEPTION 'Expected active lease dedup suppression: %', v_res;
  END IF;

  PERFORM public.instadm_finalize_notification_delivery(v_deliv_id, 'failed', 'resend', NULL, 'temp_500');
  v_res := public.instadm_claim_notification_delivery(v_ws, 'token_expiring', v_key_retry, 'en', repeat('a', 64), v_owner, NULL, '{}'::jsonb);
  IF (v_res->>'claimed')::boolean IS NOT TRUE OR (v_res->>'attempt_count')::int <> 2 THEN
    RAISE EXCEPTION 'Expected retry attempt=2 after failed: %', v_res;
  END IF;

  PERFORM public.instadm_finalize_notification_delivery(v_deliv_id, 'skipped_unconfigured', 'none', NULL, 'no_key');
  v_res := public.instadm_claim_notification_delivery(v_ws, 'token_expiring', v_key_retry, 'en', repeat('a', 64), v_owner, NULL, '{}'::jsonb);
  IF (v_res->>'claimed')::boolean IS NOT TRUE OR (v_res->>'attempt_count')::int <> 3 THEN
    RAISE EXCEPTION 'Expected retry attempt=3 after skipped_unconfigured: %', v_res;
  END IF;

  PERFORM public.instadm_finalize_notification_delivery(v_deliv_id, 'failed', 'resend', NULL, 'still_500');
  v_res := public.instadm_claim_notification_delivery(v_ws, 'token_expiring', v_key_retry, 'en', repeat('a', 64), v_owner, NULL, '{}'::jsonb);
  IF (v_res->>'claimed')::boolean IS NOT FALSE OR v_res->>'reason' <> 'max_attempts_reached' THEN
    RAISE EXCEPTION 'Expected max_attempts_reached after 3 attempts: %', v_res;
  END IF;

  -- 2. Expired in-flight lease transitions to 'uncertain' instead of blind resend
  v_res := public.instadm_claim_notification_delivery(v_ws, 'reauth_required', v_key_exp, 'es', repeat('b', 64), v_owner, NULL, '{}'::jsonb);
  v_deliv_id := (v_res->>'delivery_id')::uuid;
  UPDATE private_integrations.instadm_notification_deliveries
     SET lease_expires_at = NOW() - INTERVAL '10 seconds'
   WHERE id = v_deliv_id;

  v_res := public.instadm_claim_notification_delivery(v_ws, 'reauth_required', v_key_exp, 'es', repeat('b', 64), v_owner, NULL, '{}'::jsonb);
  IF (v_res->>'claimed')::boolean IS NOT FALSE OR v_res->>'reason' <> 'lease_expired_uncertain' THEN
    RAISE EXCEPTION 'Expected expired lease to transition to lease_expired_uncertain: %', v_res;
  END IF;
END;
$$;

SELECT 'instadm_phase10_notification_retry_passed' AS result;

ROLLBACK;
