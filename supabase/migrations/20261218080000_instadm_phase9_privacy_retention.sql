-- =============================================================================
-- BIOLIO INSTADM PHASE 9 (STAGE 9.7) — PRIVACY RETENTION CLEANUP &
-- OUTCOME_UNKNOWN / REPLAY WINDOW PROTECTION
-- File: supabase/migrations/20261218080000_instadm_phase9_privacy_retention.sql
--
-- Forward-only migration:
-- 1. Hardens `instadm_purge_expired_inbound_events` so expired inbound events
--    linked to active/unresolved `OUTCOME_UNKNOWN` deliveries or active
--    webhook replay suppression windows are preserved until resolved.
-- 2. Adds `instadm_run_privacy_retention_cleanup` for bounded retention
--    cleanup of expired inbound events, old rate windows, old completed
--    queue records (excluding outcome_unknown/dead_letter/active), and
--    closed-workspace contact PII past retention.
-- =============================================================================

BEGIN;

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

  WITH eligible AS (
    SELECT ev.id
      FROM public.instadm_inbound_events ev
     WHERE ev.retention_expires_at <= v_now
       -- Preserve active webhook replay suppression window
       AND (ev.last_duplicate_at IS NULL OR ev.last_duplicate_at <= v_now - INTERVAL '24 hours')
       -- Never purge while an inbound worker lease holds the event
       AND NOT EXISTS (
         SELECT 1
           FROM private_integrations.instadm_inbound_queue iq
          WHERE iq.inbound_event_id = ev.id
            AND iq.status = 'leased'
       )
       -- Preserve inbound event lineage for active or unresolved OUTCOME_UNKNOWN deliveries
       AND NOT EXISTS (
         SELECT 1
           FROM public.instadm_deliveries d
          WHERE d.inbound_event_id = ev.id
            AND (
              d.status IN ('PLANNED', 'QUEUED', 'PROCESSING', 'AWAITING_RESPONSE', 'OUTCOME_UNKNOWN')
              OR EXISTS (
                SELECT 1
                  FROM private_integrations.instadm_send_attempts sa
                 WHERE sa.delivery_id = d.id
                   AND sa.status IN ('reserved', 'dispatching', 'outcome_unknown')
              )
            )
       )
     ORDER BY ev.retention_expires_at ASC, ev.id ASC
     LIMIT v_limit
     FOR UPDATE OF ev SKIP LOCKED
  ),
  del AS (
    DELETE FROM public.instadm_inbound_events ev
     USING eligible e
     WHERE ev.id = e.id
    RETURNING ev.id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_deleted FROM del;

  RETURN jsonb_build_object('ok', true, 'deleted_events', v_deleted);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_purge_expired_inbound_events(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_purge_expired_inbound_events(INTEGER) TO service_role;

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

  RETURN jsonb_build_object(
    'ok', true,
    'deleted_inbound_events', v_deleted_events,
    'deleted_rate_windows', v_deleted_rate_windows,
    'deleted_completed_outbound_jobs', v_deleted_outbound_jobs,
    'deleted_completed_inbound_jobs', v_deleted_inbound_jobs,
    'anonymized_closed_contacts', v_anonymized_contacts
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_run_privacy_retention_cleanup(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_run_privacy_retention_cleanup(INTEGER) TO service_role;

COMMIT;
