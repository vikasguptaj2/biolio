-- =============================================================================
-- BIOLIO INSTADM PHASE 10.8 — NOTIFICATION RETRY & UNCERTAIN LEASE RECOVERY
-- File: supabase/migrations/20261219030000_instadm_phase10_notification_retry.sql
--
-- Forward-only migration fixing permanent dedup suppression of failed,
-- skipped_unconfigured, or crashed-mid-send operational notifications:
--   1. Adds attempt_count, max_attempts, lease_expires_at, updated_at columns.
--   2. Adds 'uncertain' status so expired in-flight leases never blindly resend.
--   3. Allows bounded retry strictly from 'failed' or 'skipped_unconfigured'.
-- =============================================================================

BEGIN;

ALTER TABLE private_integrations.instadm_notification_deliveries
  ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp();

ALTER TABLE private_integrations.instadm_notification_deliveries
  DROP CONSTRAINT IF EXISTS instadm_notification_deliveries_attempt_count_check,
  ADD CONSTRAINT instadm_notification_deliveries_attempt_count_check CHECK (attempt_count >= 1);

ALTER TABLE private_integrations.instadm_notification_deliveries
  DROP CONSTRAINT IF EXISTS instadm_notification_deliveries_max_attempts_check,
  ADD CONSTRAINT instadm_notification_deliveries_max_attempts_check CHECK (max_attempts >= 1);

ALTER TABLE private_integrations.instadm_notification_deliveries
  DROP CONSTRAINT IF EXISTS instadm_notification_deliveries_status_check,
  ADD CONSTRAINT instadm_notification_deliveries_status_check CHECK (
    status IN ('queued', 'sent', 'suppressed', 'skipped_unconfigured', 'failed', 'uncertain')
  );

CREATE INDEX IF NOT EXISTS idx_instadm_notif_deliv_queued_lease
  ON private_integrations.instadm_notification_deliveries (lease_expires_at)
  WHERE status = 'queued';

CREATE OR REPLACE FUNCTION public.instadm_claim_notification_delivery(
  p_workspace_id UUID,
  p_notification_kind TEXT,
  p_dedup_key TEXT,
  p_locale TEXT,
  p_recipient_email_hash TEXT,
  p_user_id UUID DEFAULT NULL,
  p_connection_id UUID DEFAULT NULL,
  p_metadata JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_lease_until TIMESTAMPTZ := v_now + INTERVAL '2 minutes';
  v_row private_integrations.instadm_notification_deliveries%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO private_integrations.instadm_notification_deliveries (
    workspace_id,
    user_id,
    connection_id,
    notification_kind,
    dedup_key,
    locale,
    recipient_email_hash,
    status,
    provider,
    attempt_count,
    max_attempts,
    lease_expires_at,
    metadata,
    updated_at
  ) VALUES (
    p_workspace_id,
    p_user_id,
    p_connection_id,
    p_notification_kind,
    p_dedup_key,
    CASE WHEN p_locale = 'es' THEN 'es' ELSE 'en' END,
    p_recipient_email_hash,
    'queued',
    'none',
    1,
    3,
    v_lease_until,
    COALESCE(p_metadata, '{}'::JSONB),
    v_now
  )
  ON CONFLICT (dedup_key) DO NOTHING
  RETURNING * INTO v_row;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true,
      'claimed', true,
      'delivery_id', v_row.id,
      'attempt_count', v_row.attempt_count,
      'retried', false
    );
  END IF;

  SELECT *
    INTO v_row
    FROM private_integrations.instadm_notification_deliveries d
   WHERE d.dedup_key = p_dedup_key
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'claimed', false, 'reason', 'claim_conflict');
  END IF;

  -- Preserve existing duplicate_dedup_key contract for active/terminal rows.
  IF v_row.status IN ('sent', 'suppressed') THEN
    RETURN jsonb_build_object('ok', true, 'claimed', false, 'reason', 'duplicate_dedup_key');
  END IF;

  IF v_row.status = 'uncertain' THEN
    RETURN jsonb_build_object('ok', true, 'claimed', false, 'reason', 'lease_expired_uncertain');
  END IF;

  IF v_row.status = 'queued' THEN
    IF v_row.lease_expires_at IS NOT NULL AND v_row.lease_expires_at > v_now THEN
      RETURN jsonb_build_object('ok', true, 'claimed', false, 'reason', 'duplicate_dedup_key');
    END IF;

    UPDATE private_integrations.instadm_notification_deliveries
       SET status = 'uncertain',
           reason = 'lease_expired_uncertain',
           lease_expires_at = NULL,
           updated_at = v_now
     WHERE id = v_row.id;

    RETURN jsonb_build_object('ok', true, 'claimed', false, 'reason', 'lease_expired_uncertain');
  END IF;

  -- Bounded retry strictly for failed or skipped_unconfigured rows.
  IF v_row.attempt_count >= v_row.max_attempts THEN
    RETURN jsonb_build_object('ok', true, 'claimed', false, 'reason', 'max_attempts_reached');
  END IF;

  UPDATE private_integrations.instadm_notification_deliveries
     SET status = 'queued',
         provider = 'none',
         reason = NULL,
         attempt_count = attempt_count + 1,
         lease_expires_at = v_lease_until,
         locale = CASE WHEN p_locale = 'es' THEN 'es' ELSE 'en' END,
         updated_at = v_now
   WHERE id = v_row.id
   RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'ok', true,
    'claimed', true,
    'delivery_id', v_row.id,
    'attempt_count', v_row.attempt_count,
    'retried', true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_claim_notification_delivery(UUID, TEXT, TEXT, TEXT, TEXT, UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_claim_notification_delivery(UUID, TEXT, TEXT, TEXT, TEXT, UUID, UUID, JSONB)
  TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_finalize_notification_delivery(
  p_delivery_id UUID,
  p_status TEXT,
  p_provider TEXT,
  p_provider_message_id TEXT DEFAULT NULL,
  p_reason TEXT DEFAULT NULL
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

  IF p_status NOT IN ('sent', 'suppressed', 'skipped_unconfigured', 'failed', 'uncertain') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_STATUS');
  END IF;
  IF p_provider NOT IN ('resend', 'none') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_PROVIDER');
  END IF;

  UPDATE private_integrations.instadm_notification_deliveries
     SET status = p_status,
         provider = p_provider,
         provider_message_id = NULLIF(pg_catalog.btrim(COALESCE(p_provider_message_id, '')), ''),
         reason = NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_reason, '')), 200), ''),
         lease_expires_at = NULL,
         sent_at = CASE WHEN p_status = 'sent' THEN v_now ELSE sent_at END,
         updated_at = v_now
   WHERE id = p_delivery_id
     AND status <> 'sent';

  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM private_integrations.instadm_notification_deliveries WHERE id = p_delivery_id AND status = 'sent') THEN
      RETURN jsonb_build_object('ok', true, 'delivery_id', p_delivery_id, 'status', 'sent', 'already_sent', true);
    END IF;
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;

  RETURN jsonb_build_object('ok', true, 'delivery_id', p_delivery_id, 'status', p_status);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_finalize_notification_delivery(UUID, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_finalize_notification_delivery(UUID, TEXT, TEXT, TEXT, TEXT)
  TO service_role;

COMMIT;
