-- =============================================================================
-- BIOLIO INSTADM PHASE 9 (STAGE 9.9) — BILINGUAL OPERATIONAL NOTIFICATIONS,
-- PREFERENCES & DEDUPLICATION LEDGER
-- File: supabase/migrations/20261218100000_instadm_phase9_notifications.sql
--
-- Forward-only migration establishing:
-- 1. Workspace/user operational notification preferences with strict RLS and
--    non-partial FK covering indexes.
-- 2. Private deduplication & delivery receipt ledger preventing alert storms
--    and avoiding plaintext recipient PII inside delivery logs.
-- 3. Service-role SECURITY DEFINER RPCs for race-safe preference init/update,
--    atomic dedup claim, delivery finalization, and bounded retention cleanup.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. PUBLIC WORKSPACE NOTIFICATION PREFERENCES
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.instadm_notification_preferences (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  locale TEXT NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'es')),
  token_expiring_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  channel_disconnected_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  critical_failure_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  weekly_digest_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (workspace_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_instadm_notif_prefs_workspace_id
  ON public.instadm_notification_preferences (workspace_id);

CREATE INDEX IF NOT EXISTS idx_instadm_notif_prefs_user_id
  ON public.instadm_notification_preferences (user_id);

CREATE INDEX IF NOT EXISTS idx_instadm_notif_prefs_updated_by
  ON public.instadm_notification_preferences (updated_by);

ALTER TABLE public.instadm_notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instadm_notification_preferences FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.instadm_notification_preferences FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.instadm_notification_preferences TO authenticated;

DROP POLICY IF EXISTS instadm_notif_prefs_owner_select ON public.instadm_notification_preferences;
CREATE POLICY instadm_notif_prefs_owner_select
  ON public.instadm_notification_preferences
  FOR SELECT
  TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1
        FROM public.workspace_members wm
        JOIN public.workspaces w ON w.id = wm.workspace_id
       WHERE wm.workspace_id = instadm_notification_preferences.workspace_id
         AND wm.user_id = (SELECT auth.uid())
         AND wm.status = 'active'
         AND w.status = 'active'
    )
  );

DROP POLICY IF EXISTS instadm_notif_prefs_owner_insert ON public.instadm_notification_preferences;
CREATE POLICY instadm_notif_prefs_owner_insert
  ON public.instadm_notification_preferences
  FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1
        FROM public.workspace_members wm
        JOIN public.workspaces w ON w.id = wm.workspace_id
       WHERE wm.workspace_id = instadm_notification_preferences.workspace_id
         AND wm.user_id = (SELECT auth.uid())
         AND wm.status = 'active'
         AND w.status = 'active'
    )
  );

DROP POLICY IF EXISTS instadm_notif_prefs_owner_update ON public.instadm_notification_preferences;
CREATE POLICY instadm_notif_prefs_owner_update
  ON public.instadm_notification_preferences
  FOR UPDATE
  TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1
        FROM public.workspace_members wm
        JOIN public.workspaces w ON w.id = wm.workspace_id
       WHERE wm.workspace_id = instadm_notification_preferences.workspace_id
         AND wm.user_id = (SELECT auth.uid())
         AND wm.status = 'active'
         AND w.status = 'active'
    )
  )
  WITH CHECK (
    user_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1
        FROM public.workspace_members wm
        JOIN public.workspaces w ON w.id = wm.workspace_id
       WHERE wm.workspace_id = instadm_notification_preferences.workspace_id
         AND wm.user_id = (SELECT auth.uid())
         AND wm.status = 'active'
         AND w.status = 'active'
    )
  );

DROP POLICY IF EXISTS instadm_notif_prefs_owner_delete ON public.instadm_notification_preferences;
CREATE POLICY instadm_notif_prefs_owner_delete
  ON public.instadm_notification_preferences
  FOR DELETE
  TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1
        FROM public.workspace_members wm
        JOIN public.workspaces w ON w.id = wm.workspace_id
       WHERE wm.workspace_id = instadm_notification_preferences.workspace_id
         AND wm.user_id = (SELECT auth.uid())
         AND wm.status = 'active'
         AND w.status = 'active'
    )
  );

-- =============================================================================
-- 2. PRIVATE DEDUPLICATION & DELIVERY RECEIPT LEDGER
-- =============================================================================
CREATE TABLE IF NOT EXISTS private_integrations.instadm_notification_deliveries (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  connection_id UUID REFERENCES public.instagram_connections(id) ON DELETE CASCADE,
  notification_kind TEXT NOT NULL CHECK (
    notification_kind IN (
      'token_expiring',
      'reauth_required',
      'channel_disconnected',
      'critical_delivery_failure',
      'weekly_digest'
    )
  ),
  dedup_key TEXT NOT NULL UNIQUE CHECK (char_length(dedup_key) BETWEEN 8 AND 240),
  locale TEXT NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'es')),
  recipient_email_hash TEXT NOT NULL CHECK (char_length(recipient_email_hash) >= 16),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'sent', 'suppressed', 'skipped_unconfigured', 'failed')
  ),
  provider TEXT NOT NULL DEFAULT 'none' CHECK (provider IN ('resend', 'none')),
  provider_message_id TEXT,
  reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_instadm_notif_deliv_workspace
  ON private_integrations.instadm_notification_deliveries (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_instadm_notif_deliv_user
  ON private_integrations.instadm_notification_deliveries (user_id);

CREATE INDEX IF NOT EXISTS idx_instadm_notif_deliv_connection
  ON private_integrations.instadm_notification_deliveries (connection_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_instadm_notif_deliv_created_at
  ON private_integrations.instadm_notification_deliveries (created_at ASC);

ALTER TABLE private_integrations.instadm_notification_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_integrations.instadm_notification_deliveries FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE private_integrations.instadm_notification_deliveries FROM PUBLIC, anon, authenticated;

-- =============================================================================
-- 3. SERVICE-ROLE RPCs FOR PREFERENCES, DEDUP CLAIM, FINALIZE & RETENTION
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_get_or_init_notification_preferences(
  p_workspace_id UUID,
  p_user_id UUID,
  p_default_locale TEXT DEFAULT 'en'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_locale TEXT := CASE WHEN p_default_locale = 'es' THEN 'es' ELSE 'en' END;
  v_row public.instadm_notification_preferences%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.workspace_members wm
      JOIN public.workspaces w ON w.id = wm.workspace_id
     WHERE wm.workspace_id = p_workspace_id
       AND wm.user_id = p_user_id
       AND wm.status = 'active'
       AND w.status = 'active'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORBIDDEN');
  END IF;

  INSERT INTO public.instadm_notification_preferences (
    workspace_id, user_id, locale, updated_by
  ) VALUES (
    p_workspace_id, p_user_id, v_locale, p_user_id
  )
  ON CONFLICT (workspace_id, user_id) DO NOTHING;

  SELECT *
    INTO v_row
    FROM public.instadm_notification_preferences
   WHERE workspace_id = p_workspace_id
     AND user_id = p_user_id;

  RETURN jsonb_build_object(
    'ok', true,
    'preferences', jsonb_build_object(
      'workspace_id', v_row.workspace_id,
      'user_id', v_row.user_id,
      'locale', v_row.locale,
      'token_expiring_enabled', v_row.token_expiring_enabled,
      'channel_disconnected_enabled', v_row.channel_disconnected_enabled,
      'critical_failure_enabled', v_row.critical_failure_enabled,
      'weekly_digest_enabled', v_row.weekly_digest_enabled,
      'updated_at', v_row.updated_at
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_or_init_notification_preferences(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_or_init_notification_preferences(UUID, UUID, TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_upsert_notification_preferences(
  p_workspace_id UUID,
  p_user_id UUID,
  p_actor_id UUID,
  p_locale TEXT DEFAULT NULL,
  p_token_expiring_enabled BOOLEAN DEFAULT NULL,
  p_channel_disconnected_enabled BOOLEAN DEFAULT NULL,
  p_critical_failure_enabled BOOLEAN DEFAULT NULL,
  p_weekly_digest_enabled BOOLEAN DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row public.instadm_notification_preferences%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_actor_id IS DISTINCT FROM p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORBIDDEN');
  END IF;

  IF p_locale IS NOT NULL AND p_locale NOT IN ('en', 'es') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_LOCALE');
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.workspace_members wm
      JOIN public.workspaces w ON w.id = wm.workspace_id
     WHERE wm.workspace_id = p_workspace_id
       AND wm.user_id = p_user_id
       AND wm.status = 'active'
       AND w.status = 'active'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORBIDDEN');
  END IF;

  INSERT INTO public.instadm_notification_preferences (
    workspace_id,
    user_id,
    locale,
    token_expiring_enabled,
    channel_disconnected_enabled,
    critical_failure_enabled,
    weekly_digest_enabled,
    updated_by,
    updated_at
  ) VALUES (
    p_workspace_id,
    p_user_id,
    COALESCE(p_locale, 'en'),
    COALESCE(p_token_expiring_enabled, TRUE),
    COALESCE(p_channel_disconnected_enabled, TRUE),
    COALESCE(p_critical_failure_enabled, TRUE),
    COALESCE(p_weekly_digest_enabled, FALSE),
    p_actor_id,
    v_now
  )
  ON CONFLICT (workspace_id, user_id) DO UPDATE
     SET locale = COALESCE(p_locale, public.instadm_notification_preferences.locale),
         token_expiring_enabled = COALESCE(
           p_token_expiring_enabled,
           public.instadm_notification_preferences.token_expiring_enabled
         ),
         channel_disconnected_enabled = COALESCE(
           p_channel_disconnected_enabled,
           public.instadm_notification_preferences.channel_disconnected_enabled
         ),
         critical_failure_enabled = COALESCE(
           p_critical_failure_enabled,
           public.instadm_notification_preferences.critical_failure_enabled
         ),
         weekly_digest_enabled = COALESCE(
           p_weekly_digest_enabled,
           public.instadm_notification_preferences.weekly_digest_enabled
         ),
         updated_by = p_actor_id,
         updated_at = v_now
  RETURNING * INTO v_row;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata
  ) VALUES (
    p_workspace_id,
    p_actor_id,
    'workspace.notifications_updated',
    'notification_preferences',
    v_row.id::TEXT,
    jsonb_build_object(
      'locale', v_row.locale,
      'token_expiring_enabled', v_row.token_expiring_enabled,
      'channel_disconnected_enabled', v_row.channel_disconnected_enabled,
      'critical_failure_enabled', v_row.critical_failure_enabled,
      'weekly_digest_enabled', v_row.weekly_digest_enabled
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'preferences', jsonb_build_object(
      'workspace_id', v_row.workspace_id,
      'user_id', v_row.user_id,
      'locale', v_row.locale,
      'token_expiring_enabled', v_row.token_expiring_enabled,
      'channel_disconnected_enabled', v_row.channel_disconnected_enabled,
      'critical_failure_enabled', v_row.critical_failure_enabled,
      'weekly_digest_enabled', v_row.weekly_digest_enabled,
      'updated_at', v_row.updated_at
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_upsert_notification_preferences(UUID, UUID, UUID, TEXT, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_upsert_notification_preferences(UUID, UUID, UUID, TEXT, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN)
  TO service_role;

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
  v_delivery_id UUID;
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
    metadata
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
    COALESCE(p_metadata, '{}'::JSONB)
  )
  ON CONFLICT (dedup_key) DO NOTHING
  RETURNING id INTO v_delivery_id;

  IF v_delivery_id IS NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'claimed', false,
      'reason', 'duplicate_dedup_key'
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'claimed', true,
    'delivery_id', v_delivery_id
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

  IF p_status NOT IN ('sent', 'suppressed', 'skipped_unconfigured', 'failed') THEN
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
         sent_at = CASE WHEN p_status = 'sent' THEN v_now ELSE sent_at END
   WHERE id = p_delivery_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;

  RETURN jsonb_build_object('ok', true, 'delivery_id', p_delivery_id, 'status', p_status);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_finalize_notification_delivery(UUID, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_finalize_notification_delivery(UUID, TEXT, TEXT, TEXT, TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_purge_old_notification_deliveries(
  p_retention_days INTEGER DEFAULT 90,
  p_batch_limit INTEGER DEFAULT 500
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_days INTEGER := LEAST(GREATEST(COALESCE(p_retention_days, 90), 7), 365);
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_batch_limit, 500), 1), 2000);
  v_deleted_deliveries INTEGER := 0;
  v_deleted_closed_prefs INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  WITH deliv_cand AS (
    SELECT id
      FROM private_integrations.instadm_notification_deliveries
     WHERE created_at <= v_now - pg_catalog.make_interval(days => v_days)
     ORDER BY created_at ASC, id ASC
     LIMIT v_limit
     FOR UPDATE SKIP LOCKED
  ),
  deliv_gone AS (
    DELETE FROM private_integrations.instadm_notification_deliveries d
     USING deliv_cand c
     WHERE d.id = c.id
    RETURNING d.id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_deleted_deliveries FROM deliv_gone;

  WITH pref_cand AS (
    SELECT np.id
      FROM public.instadm_notification_preferences np
      JOIN public.workspaces w ON w.id = np.workspace_id
     WHERE w.status = 'closed_anonymized'
     ORDER BY np.updated_at ASC, np.id ASC
     LIMIT v_limit
     FOR UPDATE OF np SKIP LOCKED
  ),
  pref_gone AS (
    DELETE FROM public.instadm_notification_preferences np
     USING pref_cand c
     WHERE np.id = c.id
    RETURNING np.id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_deleted_closed_prefs FROM pref_gone;

  RETURN jsonb_build_object(
    'ok', true,
    'deleted_deliveries', v_deleted_deliveries,
    'deleted_closed_preferences', v_deleted_closed_prefs,
    'retention_days', v_days
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_purge_old_notification_deliveries(INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_purge_old_notification_deliveries(INTEGER, INTEGER)
  TO service_role;

COMMIT;
