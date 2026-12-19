-- =============================================================================
-- BIOLIO INSTADM PHASE 10 FINAL REMEDIATION (STEP 1) —
-- MANUAL MESSAGE LEDGER DPDP EXPORT & RETENTION LIFECYCLE
-- File: supabase/migrations/20261219040000_instadm_phase10r_manual_send_privacy.sql
--
-- Forward-only migration:
-- 1. Adds workspace-scoped index on private_integrations.instadm_manual_message_sends
--    for bounded DPDP export and retention scans.
-- 2. Adds service_role-only RPC public.instadm_export_manual_message_sends returning
--    paginated non-secret rows + authoritative total_count (strictly omitting
--    idempotency_key, request_digest, recipient_external_id, and error_summary).
-- 3. Extends public.instadm_run_privacy_retention_cleanup to redact closed-workspace
--    terminal manual sends (>30d) and delete expired terminal sends (>90d) while
--    strictly preserving active 'sending' and unresolved 'outcome_unknown' rows.
-- =============================================================================

BEGIN;

CREATE INDEX IF NOT EXISTS idx_instadm_manual_sends_ws_created_id
  ON private_integrations.instadm_manual_message_sends (workspace_id, created_at DESC, id DESC);

CREATE OR REPLACE FUNCTION public.instadm_export_manual_message_sends(
  p_workspace_id UUID,
  p_limit INTEGER DEFAULT 500,
  p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 500);
  v_offset INTEGER := GREATEST(COALESCE(p_offset, 0), 0);
  v_total BIGINT := 0;
  v_rows JSONB := '[]'::jsonb;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_workspace_id IS NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'VALIDATION_FAILED',
      'message', 'workspace_id is required.'
    );
  END IF;

  SELECT pg_catalog.count(*)
    INTO v_total
    FROM private_integrations.instadm_manual_message_sends s
   WHERE s.workspace_id = p_workspace_id;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(sub.row_obj ORDER BY sub.created_at DESC, sub.id DESC),
    '[]'::jsonb
  )
    INTO v_rows
    FROM (
      SELECT
        s.created_at,
        s.id,
        jsonb_build_object(
          'id', s.id,
          'connection_id', s.connection_id,
          'actor_user_id', s.actor_user_id,
          'provider_mode', s.provider_mode,
          'conversation_id', s.conversation_id,
          'message_text', s.message_text,
          'status', s.status,
          'attempt_count', s.attempt_count,
          'provider_message_id', s.provider_message_id,
          'http_status', s.http_status,
          'error_code', s.error_code,
          'definitively_unsent', s.definitively_unsent,
          'sent_at', s.sent_at,
          'created_at', s.created_at,
          'updated_at', s.updated_at
        ) AS row_obj
      FROM private_integrations.instadm_manual_message_sends s
      WHERE s.workspace_id = p_workspace_id
      ORDER BY s.created_at DESC, s.id DESC
      LIMIT v_limit
      OFFSET v_offset
    ) sub;

  RETURN jsonb_build_object(
    'ok', true,
    'total_count', v_total,
    'rows', v_rows
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_export_manual_message_sends(UUID, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_export_manual_message_sends(UUID, INTEGER, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_run_privacy_retention_cleanup(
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
  v_inbound_res JSONB;
  v_deleted_events INTEGER := 0;
  v_deleted_rate_windows INTEGER := 0;
  v_deleted_outbound_jobs INTEGER := 0;
  v_deleted_inbound_jobs INTEGER := 0;
  v_anonymized_contacts INTEGER := 0;
  v_anonymized_manual_sends INTEGER := 0;
  v_deleted_manual_sends INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  v_inbound_res := public.instadm_purge_expired_inbound_events(v_limit);
  v_deleted_events := COALESCE((v_inbound_res->>'deleted_events')::integer, 0);

  -- Clean expired rate windows older than 7 days unless bound to active/unknown attempts
  WITH rw_cand AS (
    SELECT rw.id
      FROM private_integrations.instadm_rate_windows rw
     WHERE rw.window_expires_at <= v_now - INTERVAL '7 days'
       AND NOT EXISTS (
         SELECT 1
           FROM private_integrations.instadm_send_attempts sa
          WHERE sa.rate_slot_id = rw.id
            AND sa.status IN ('reserved', 'dispatching', 'outcome_unknown')
       )
     ORDER BY rw.window_expires_at ASC, rw.id ASC
     LIMIT v_limit
     FOR UPDATE OF rw SKIP LOCKED
  ),
  del_rw AS (
    DELETE FROM private_integrations.instadm_rate_windows rw
     USING rw_cand c
     WHERE rw.id = c.id
    RETURNING rw.id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_deleted_rate_windows FROM del_rw;

  -- Clean completed outbound queue rows older than 30 days (strictly preserve outcome_unknown/dead_letter)
  WITH out_cand AS (
    SELECT q.id
      FROM private_integrations.instadm_outbound_queue q
     WHERE q.status = 'completed'
       AND q.completed_at IS NOT NULL
       AND q.completed_at <= v_now - INTERVAL '30 days'
       AND NOT EXISTS (
         SELECT 1
           FROM private_integrations.instadm_send_attempts sa
          WHERE sa.job_id = q.id
            AND sa.status IN ('reserved', 'dispatching', 'outcome_unknown')
       )
     ORDER BY q.completed_at ASC, q.id ASC
     LIMIT v_limit
     FOR UPDATE OF q SKIP LOCKED
  ),
  del_out AS (
    DELETE FROM private_integrations.instadm_outbound_queue q
     USING out_cand c
     WHERE q.id = c.id
    RETURNING q.id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_deleted_outbound_jobs FROM del_out;

  -- Clean completed inbound queue rows older than 30 days
  WITH in_cand AS (
    SELECT q.id
      FROM private_integrations.instadm_inbound_queue q
     WHERE q.status = 'completed'
       AND q.completed_at IS NOT NULL
       AND q.completed_at <= v_now - INTERVAL '30 days'
     ORDER BY q.completed_at ASC, q.id ASC
     LIMIT v_limit
     FOR UPDATE OF q SKIP LOCKED
  ),
  del_in AS (
    DELETE FROM private_integrations.instadm_inbound_queue q
     USING in_cand c
     WHERE q.id = c.id
    RETURNING q.id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_deleted_inbound_jobs FROM del_in;

  -- Anonymize closed-workspace contact display metadata past 30-day retention window
  WITH cnt_cand AS (
    SELECT c.id
      FROM public.instadm_contacts c
      JOIN public.workspaces w ON w.id = c.workspace_id
     WHERE w.status = 'closed_anonymized'
       AND c.updated_at <= v_now - INTERVAL '30 days'
       AND (c.username IS NOT NULL OR c.display_name IS NOT NULL OR c.avatar_url IS NOT NULL)
     ORDER BY c.updated_at ASC, c.id ASC
     LIMIT v_limit
     FOR UPDATE OF c SKIP LOCKED
  ),
  upd_cnt AS (
    UPDATE public.instadm_contacts c
       SET username = NULL,
           display_name = NULL,
           avatar_url = NULL,
           updated_at = v_now
      FROM cnt_cand cand
     WHERE c.id = cand.id
    RETURNING c.id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_anonymized_contacts FROM upd_cnt;

  -- Redact closed-workspace terminal manual DM send text past 30-day retention (preserve sending/outcome_unknown)
  WITH ms_anon_cand AS (
    SELECT s.id
      FROM private_integrations.instadm_manual_message_sends s
      JOIN public.workspaces w ON w.id = s.workspace_id
     WHERE w.status = 'closed_anonymized'
       AND s.status IN ('sent', 'failed_unsent')
       AND s.updated_at <= v_now - INTERVAL '30 days'
       AND (s.message_text <> '[redacted]' OR s.actor_user_id IS NOT NULL OR s.error_summary IS NOT NULL)
     ORDER BY s.updated_at ASC, s.id ASC
     LIMIT v_limit
     FOR UPDATE OF s SKIP LOCKED
  ),
  upd_ms AS (
    UPDATE private_integrations.instadm_manual_message_sends s
       SET message_text = '[redacted]',
           actor_user_id = NULL,
           error_summary = NULL,
           updated_at = v_now
      FROM ms_anon_cand cand
     WHERE s.id = cand.id
    RETURNING s.id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_anonymized_manual_sends FROM upd_ms;

  -- Delete terminal manual DM sends older than 90 days (strictly preserve sending/outcome_unknown)
  WITH ms_del_cand AS (
    SELECT s.id
      FROM private_integrations.instadm_manual_message_sends s
     WHERE s.status IN ('sent', 'failed_unsent')
       AND s.updated_at <= v_now - INTERVAL '90 days'
     ORDER BY s.updated_at ASC, s.id ASC
     LIMIT v_limit
     FOR UPDATE OF s SKIP LOCKED
  ),
  del_ms AS (
    DELETE FROM private_integrations.instadm_manual_message_sends s
     USING ms_del_cand cand
     WHERE s.id = cand.id
    RETURNING s.id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_deleted_manual_sends FROM del_ms;

  RETURN jsonb_build_object(
    'ok', true,
    'deleted_inbound_events', v_deleted_events,
    'deleted_rate_windows', v_deleted_rate_windows,
    'deleted_completed_outbound_jobs', v_deleted_outbound_jobs,
    'deleted_completed_inbound_jobs', v_deleted_inbound_jobs,
    'anonymized_closed_contacts', v_anonymized_contacts,
    'anonymized_closed_manual_sends', v_anonymized_manual_sends,
    'deleted_expired_manual_sends', v_deleted_manual_sends
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_run_privacy_retention_cleanup(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_run_privacy_retention_cleanup(INTEGER) TO service_role;

COMMIT;
