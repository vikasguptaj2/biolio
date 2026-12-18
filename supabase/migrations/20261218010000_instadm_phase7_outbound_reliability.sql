-- =============================================================================
-- BIOLIO INSTADM PHASE 7 — OUTBOUND DELIVERY ENGINE, DURABLE SEND RESERVATIONS,
-- ACTION STATE MACHINE, IMMUTABLE VERSION LINKS & RECONCILIATION AUDIT
-- File: supabase/migrations/20261218010000_instadm_phase7_outbound_reliability.sql
--
-- Forward-only migration on top of Phases 1-6. Preserves all BioLink tables,
-- Phase 2-6 InstaDM contracts, RLS tenant boundaries, and fail-closed live
-- Instagram automation pause defaults (`feature.instagram_automation_enabled = false`).
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. EXTEND public.instadm_deliveries & public.instadm_delivery_actions
-- =============================================================================
DO $$
DECLARE
  v_conname TEXT;
BEGIN
  FOR v_conname IN
    SELECT c.conname
      FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.conrelid = 'public.instadm_deliveries'::regclass
       AND c.contype = 'c'
       AND pg_catalog.array_length(c.conkey, 1) = 1
       AND a.attname = 'status'
  LOOP
    EXECUTE pg_catalog.format('ALTER TABLE public.instadm_deliveries DROP CONSTRAINT IF EXISTS %I;', v_conname);
  END LOOP;
END;
$$;

ALTER TABLE public.instadm_deliveries
  ADD COLUMN IF NOT EXISTS continuation_generation INTEGER NOT NULL DEFAULT 0 CHECK (continuation_generation >= 0),
  ADD COLUMN IF NOT EXISTS messaging_eligibility_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS planned_public_reply_text TEXT,
  ADD COLUMN IF NOT EXISTS planned_public_reply_variant_index INTEGER,
  ADD COLUMN IF NOT EXISTS pending_continuation JSONB,
  ADD COLUMN IF NOT EXISTS delivery_confirmation TEXT CHECK (delivery_confirmation IS NULL OR delivery_confirmation IN ('provider_accepted_not_read_receipt')),
  ADD COLUMN IF NOT EXISTS provider_capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reconciled_by UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL;

ALTER TABLE public.instadm_deliveries
  ADD CONSTRAINT chk_instadm_deliveries_status_v2
    CHECK (status IN (
      'PLANNED', 'QUEUED', 'PROCESSING', 'AWAITING_RESPONSE',
      'SENT', 'SUPPRESSED', 'SKIPPED', 'CANCELED',
      'FAILED', 'EXPIRED', 'OUTCOME_UNKNOWN'
    ));

CREATE INDEX IF NOT EXISTS idx_fk_instadm_deliveries_reconciled_by
  ON public.instadm_deliveries (reconciled_by);

ALTER TABLE public.instadm_delivery_actions
  ADD COLUMN IF NOT EXISTS action_state TEXT NOT NULL DEFAULT 'READY',
  ADD COLUMN IF NOT EXISTS depends_on_action_id UUID REFERENCES public.instadm_delivery_actions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS continuation_generation INTEGER NOT NULL DEFAULT 0 CHECK (continuation_generation >= 0),
  ADD COLUMN IF NOT EXISTS action_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS eligibility_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS retry_after_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deferral_count INTEGER NOT NULL DEFAULT 0 CHECK (deferral_count >= 0),
  ADD COLUMN IF NOT EXISTS request_digest TEXT,
  ADD COLUMN IF NOT EXISTS provider_accepted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS definitive_failure_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS outcome_unknown_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS dead_lettered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS canceled_at TIMESTAMPTZ;

UPDATE public.instadm_delivery_actions
   SET action_state = CASE outcome
     WHEN 'accepted' THEN 'PROVIDER_ACCEPTED'
     WHEN 'outcome_unknown' THEN 'OUTCOME_UNKNOWN'
     WHEN 'permanent_error' THEN 'FAILED_PERMANENTLY'
     WHEN 'transient_error' THEN 'RETRY_SCHEDULED'
     WHEN 'rate_limited' THEN 'DEFERRED'
     WHEN 'in_flight' THEN 'DISPATCHING'
     ELSE 'READY'
   END
 WHERE action_state = 'READY' AND outcome IS NOT NULL;

ALTER TABLE public.instadm_delivery_actions
  DROP CONSTRAINT IF EXISTS chk_instadm_delivery_actions_state,
  ADD CONSTRAINT chk_instadm_delivery_actions_state
    CHECK (action_state IN (
      'BLOCKED', 'READY', 'RESERVED', 'DISPATCHING', 'DEFERRED',
      'RETRY_SCHEDULED', 'PROVIDER_ACCEPTED', 'FAILED_PERMANENTLY',
      'OUTCOME_UNKNOWN', 'CANCELED', 'DEAD_LETTERED'
    ));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
     WHERE conname = 'uq_instadm_delivery_actions_id_deliv_ws'
       AND conrelid = 'public.instadm_delivery_actions'::regclass
  ) THEN
    ALTER TABLE public.instadm_delivery_actions
      ADD CONSTRAINT uq_instadm_delivery_actions_id_deliv_ws
      UNIQUE (id, delivery_id, workspace_id);
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_fk_instadm_delivery_actions_depends_on
  ON public.instadm_delivery_actions (depends_on_action_id);

CREATE INDEX IF NOT EXISTS idx_instadm_delivery_actions_state
  ON public.instadm_delivery_actions (delivery_id, action_kind, action_state);

-- =============================================================================
-- 2. EXTEND QUEUE, CONNECTIONS & RATE WINDOWS
-- =============================================================================
ALTER TABLE private_integrations.instadm_outbound_queue
  ADD COLUMN IF NOT EXISTS action_id UUID REFERENCES public.instadm_delivery_actions(id) ON DELETE CASCADE;

ALTER TABLE private_integrations.instadm_outbound_queue
  DROP CONSTRAINT IF EXISTS chk_instadm_outbound_queue_job_kind,
  ADD CONSTRAINT chk_instadm_outbound_queue_job_kind
    CHECK (job_kind IN ('start', 'postback', 'action_step', 'public_reply'));

CREATE INDEX IF NOT EXISTS idx_fk_instadm_outbound_queue_action
  ON private_integrations.instadm_outbound_queue (action_id);

ALTER TABLE public.instagram_connections
  ADD COLUMN IF NOT EXISTS cooldown_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cooldown_reason TEXT;

-- =============================================================================
-- 3. DURABLE PRE-DISPATCH SEND ATTEMPTS (PRIVATE SCHEMA ONLY)
-- =============================================================================
CREATE TABLE IF NOT EXISTS private_integrations.instadm_send_attempts (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  connection_id UUID NOT NULL,
  provider_mode TEXT NOT NULL CHECK (provider_mode IN ('live', 'sandbox')),
  delivery_id UUID NOT NULL,
  action_id UUID NOT NULL,
  job_id UUID REFERENCES private_integrations.instadm_outbound_queue(id) ON DELETE SET NULL,
  attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
  action_kind TEXT NOT NULL CHECK (action_kind IN ('opening_dm', 'follow_check', 'follow_gate_dm', 'content_dm', 'public_reply')),
  idempotency_key TEXT NOT NULL UNIQUE,
  request_digest TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  lease_token UUID,
  fence_token BIGINT NOT NULL CHECK (fence_token >= 0),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN (
    'reserved', 'dispatching', 'provider_accepted', 'definitive_failure',
    'outcome_unknown', 'reconciled_accepted', 'reconciled_unsent', 'canceled'
  )),
  rate_slot_id BIGINT,
  http_status INTEGER,
  provider_message_id TEXT,
  provider_error_code TEXT,
  provider_error_subcode TEXT,
  provider_outcome TEXT CHECK (provider_outcome IS NULL OR provider_outcome IN (
    'confirmed_acceptance', 'definitive_rejection', 'retryable_rejection',
    'auth_failure', 'permission_failure', 'rate_limited', 'window_closed',
    'invalid_recipient_or_media', 'unsupported_action', 'outcome_unknown',
    'pre_send_aborted', 'expired_eligibility'
  )),
  sanitized_summary TEXT,
  reserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  dispatching_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  reconciled_at TIMESTAMPTZ,
  reconciled_by UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  reconciled_reason TEXT,
  FOREIGN KEY (connection_id, workspace_id) REFERENCES public.instagram_connections(id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (delivery_id, workspace_id) REFERENCES public.instadm_deliveries(id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (action_id, delivery_id, workspace_id) REFERENCES public.instadm_delivery_actions(id, delivery_id, workspace_id) ON DELETE CASCADE
);

-- Non-partial covering FK indexes
CREATE INDEX IF NOT EXISTS idx_fk_send_attempts_ws ON private_integrations.instadm_send_attempts (workspace_id);
CREATE INDEX IF NOT EXISTS idx_fk_send_attempts_conn ON private_integrations.instadm_send_attempts (connection_id, workspace_id);
CREATE INDEX IF NOT EXISTS idx_fk_send_attempts_deliv ON private_integrations.instadm_send_attempts (delivery_id, workspace_id);
CREATE INDEX IF NOT EXISTS idx_fk_send_attempts_action ON private_integrations.instadm_send_attempts (action_id, delivery_id, workspace_id);
CREATE INDEX IF NOT EXISTS idx_fk_send_attempts_job ON private_integrations.instadm_send_attempts (job_id);
CREATE INDEX IF NOT EXISTS idx_fk_send_attempts_reconciled_by ON private_integrations.instadm_send_attempts (reconciled_by);

-- Physical duplicate-send prevention guards at database level
CREATE UNIQUE INDEX IF NOT EXISTS uidx_send_attempts_active_action
  ON private_integrations.instadm_send_attempts (action_id)
  WHERE status IN ('reserved', 'dispatching');

CREATE UNIQUE INDEX IF NOT EXISTS uidx_send_attempts_accepted_action
  ON private_integrations.instadm_send_attempts (action_id)
  WHERE status IN ('provider_accepted', 'reconciled_accepted');

CREATE UNIQUE INDEX IF NOT EXISTS uidx_send_attempts_unknown_action
  ON private_integrations.instadm_send_attempts (action_id)
  WHERE status = 'outcome_unknown';

ALTER TABLE private_integrations.instadm_rate_windows
  ADD COLUMN IF NOT EXISTS action_id UUID REFERENCES public.instadm_delivery_actions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS attempt_id UUID REFERENCES private_integrations.instadm_send_attempts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS scope_kind TEXT NOT NULL DEFAULT 'private_reply' CHECK (scope_kind IN ('private_reply', 'direct_message', 'public_reply')),
  ADD COLUMN IF NOT EXISTS provider_mode TEXT NOT NULL DEFAULT 'sandbox' CHECK (provider_mode IN ('live', 'sandbox')),
  ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS finalized_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_fk_rate_windows_action ON private_integrations.instadm_rate_windows (action_id);
CREATE INDEX IF NOT EXISTS idx_fk_rate_windows_attempt ON private_integrations.instadm_rate_windows (attempt_id);
CREATE INDEX IF NOT EXISTS idx_rate_windows_active_lookup
  ON private_integrations.instadm_rate_windows (connection_id, provider_mode, scope_kind, window_expires_at DESC)
  WHERE released_at IS NULL;

-- =============================================================================
-- 4. IMMUTABLE VERSIONED TRACKED LINKS & BOT-AWARE CLICK ATTRIBUTION
-- =============================================================================
ALTER TABLE public.instadm_tracked_links
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.instadm_rule_version_links (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  rule_id UUID NOT NULL,
  rule_version_id UUID NOT NULL,
  tracked_link_id UUID REFERENCES public.instadm_tracked_links(id) ON DELETE SET NULL,
  position INTEGER NOT NULL CHECK (position >= 0 AND position < 3),
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[A-Za-z0-9]{6,24}$'),
  label TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(label)) BETWEEN 1 AND 40),
  destination_url TEXT NOT NULL CHECK (destination_url ~* '^https?://' AND destination_url !~ '[[:cntrl:]]'),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (rule_version_id, position),
  FOREIGN KEY (rule_id, workspace_id) REFERENCES public.automation_rules(id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (rule_version_id, workspace_id) REFERENCES public.instadm_rule_versions(id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_fk_rule_version_links_ws ON public.instadm_rule_version_links (workspace_id);
CREATE INDEX IF NOT EXISTS idx_fk_rule_version_links_rule ON public.instadm_rule_version_links (rule_id, workspace_id);
CREATE INDEX IF NOT EXISTS idx_fk_rule_version_links_ver ON public.instadm_rule_version_links (rule_version_id, workspace_id);
CREATE INDEX IF NOT EXISTS idx_fk_rule_version_links_tl ON public.instadm_rule_version_links (tracked_link_id);

ALTER TABLE public.instadm_link_clicks
  ADD COLUMN IF NOT EXISTS version_link_id UUID REFERENCES public.instadm_rule_version_links(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS action_id UUID REFERENCES public.instadm_delivery_actions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_bot_suspected BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS click_attribution_kind TEXT NOT NULL DEFAULT 'human_suspected' CHECK (click_attribution_kind IN ('human_suspected', 'scanner_or_bot'));

CREATE INDEX IF NOT EXISTS idx_fk_link_clicks_version_link ON public.instadm_link_clicks (version_link_id);
CREATE INDEX IF NOT EXISTS idx_fk_link_clicks_action ON public.instadm_link_clicks (action_id);

-- Backfill existing rule_version_id -> instadm_rule_version_links safely using rule_id + version_number suffix where unique
INSERT INTO public.instadm_rule_version_links (
  workspace_id, rule_id, rule_version_id, tracked_link_id, position, slug, label, destination_url, is_active, created_at
)
SELECT
  rv.workspace_id,
  rv.rule_id,
  rv.id,
  tl.id,
  tl.position,
  pg_catalog.left(tl.slug || 'v' || rv.version_number::text, 24),
  tl.label,
  tl.destination_url,
  tl.is_active,
  rv.created_at
FROM public.instadm_rule_versions rv
JOIN public.instadm_tracked_links tl
  ON tl.rule_id = rv.rule_id AND tl.workspace_id = rv.workspace_id
WHERE NOT EXISTS (
  SELECT 1 FROM public.instadm_rule_version_links rvl
   WHERE rvl.rule_version_id = rv.id AND rvl.position = tl.position
)
ON CONFLICT (slug) DO NOTHING;

-- =============================================================================
-- 5. APPEND-ONLY OPERATOR RECOVERY AUDIT TABLE (PRIVATE SCHEMA)
-- =============================================================================
CREATE TABLE IF NOT EXISTS private_integrations.instadm_operator_recovery_audit (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  delivery_id UUID NOT NULL,
  action_id UUID REFERENCES public.instadm_delivery_actions(id) ON DELETE SET NULL,
  attempt_id UUID REFERENCES private_integrations.instadm_send_attempts(id) ON DELETE SET NULL,
  actor_user_id UUID NOT NULL,
  actor_surface TEXT NOT NULL CHECK (actor_surface IN ('admin_console', 'workspace_api', 'system_reconcile')),
  operation TEXT NOT NULL CHECK (operation IN ('reconcile_accepted', 'reconcile_unsent', 'replay_dead_letter', 'cancel_action', 'cancel_delivery')),
  previous_delivery_state TEXT,
  new_delivery_state TEXT,
  previous_action_state TEXT,
  new_action_state TEXT,
  previous_attempt_state TEXT,
  new_attempt_state TEXT,
  evidence_type TEXT,
  evidence_ref TEXT,
  reason TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (delivery_id, workspace_id) REFERENCES public.instadm_deliveries(id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_fk_recovery_audit_ws ON private_integrations.instadm_operator_recovery_audit (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fk_recovery_audit_deliv ON private_integrations.instadm_operator_recovery_audit (delivery_id, workspace_id);
CREATE INDEX IF NOT EXISTS idx_fk_recovery_audit_action ON private_integrations.instadm_operator_recovery_audit (action_id);
CREATE INDEX IF NOT EXISTS idx_fk_recovery_audit_attempt ON private_integrations.instadm_operator_recovery_audit (attempt_id);

CREATE OR REPLACE FUNCTION private_integrations.prevent_recovery_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'instadm_operator_recovery_audit is append-only.' USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_immutable_recovery_audit ON private_integrations.instadm_operator_recovery_audit;
CREATE TRIGGER trg_immutable_recovery_audit
  BEFORE UPDATE OR DELETE ON private_integrations.instadm_operator_recovery_audit
  FOR EACH ROW EXECUTE FUNCTION private_integrations.prevent_recovery_audit_mutation();

-- =============================================================================
-- 6. RLS & LEAST-PRIVILEGE GRANTS FOR ALL PHASE 7 TABLES
-- =============================================================================
ALTER TABLE public.instadm_rule_version_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.instadm_rule_version_links FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.instadm_rule_version_links TO service_role;
GRANT SELECT ON public.instadm_rule_version_links TO authenticated;

DROP POLICY IF EXISTS "members_or_admin_read_instadm_rule_version_links" ON public.instadm_rule_version_links;
CREATE POLICY "members_or_admin_read_instadm_rule_version_links"
  ON public.instadm_rule_version_links FOR SELECT TO authenticated
  USING (public.is_active_workspace_member(workspace_id) OR public.has_admin_permission('automation.read'));

DO $$
DECLARE
  v_priv TEXT;
BEGIN
  FOREACH v_priv IN ARRAY ARRAY['instadm_send_attempts', 'instadm_operator_recovery_audit'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE private_integrations.%I ENABLE ROW LEVEL SECURITY;', v_priv);
    EXECUTE pg_catalog.format('REVOKE ALL PRIVILEGES ON TABLE private_integrations.%I FROM PUBLIC, anon, authenticated;', v_priv);
    EXECUTE pg_catalog.format('GRANT ALL PRIVILEGES ON TABLE private_integrations.%I TO service_role;', v_priv);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS deny_all_client_access ON private_integrations.%I;', v_priv);
    EXECUTE pg_catalog.format(
      'CREATE POLICY deny_all_client_access ON private_integrations.%I FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);',
      v_priv
    );
  END LOOP;
END;
$$;

-- =============================================================================
-- 7. IMMUTABLE RULE VERSION LINK SNAPSHOTTING & PHASE 7 TRANSACTIONAL RPCs
-- =============================================================================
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
  v_link RECORD;
  v_ver_slug TEXT;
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

  -- Snapshot tracked links immutably per rule_version_id so automation edits never hijack earlier delivered URLs
  FOR v_link IN
    SELECT * FROM public.instadm_tracked_links
     WHERE rule_id = v_rule.id AND workspace_id = v_rule.workspace_id
     ORDER BY position ASC
  LOOP
    v_ver_slug := pg_catalog.left(
      pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''),
      12
    );
    INSERT INTO public.instadm_rule_version_links (
      workspace_id, rule_id, rule_version_id, tracked_link_id,
      position, slug, label, destination_url, is_active, created_at
    ) VALUES (
      v_rule.workspace_id, v_rule.id, v_version_id, v_link.id,
      v_link.position, v_ver_slug, v_link.label, v_link.destination_url,
      COALESCE(v_link.is_active, TRUE), pg_catalog.clock_timestamp()
    );
  END LOOP;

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

-- 7.1 Updated Click Registration (single unambiguous 4-arg signature with defaults,
-- checks immutable version links first + bot suspicion + rule-version lookup)
DROP FUNCTION IF EXISTS public.instadm_register_tracked_link_click(TEXT, UUID, TEXT);

CREATE OR REPLACE FUNCTION public.instadm_register_tracked_link_click(
  p_slug TEXT,
  p_delivery_id UUID DEFAULT NULL,
  p_visitor_hash TEXT DEFAULT NULL,
  p_is_bot_suspected BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_clean_slug TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_slug, '')), '');
  v_vlink public.instadm_rule_version_links%ROWTYPE;
  v_link public.instadm_tracked_links%ROWTYPE;
  v_deliv public.instadm_deliveries%ROWTYPE;
  v_valid_delivery UUID := NULL;
  v_dest_url TEXT := NULL;
  v_rule_id UUID := NULL;
  v_ws_id UUID := NULL;
  v_link_id UUID := NULL;
  v_vlink_id UUID := NULL;
  v_attr_kind TEXT := CASE WHEN COALESCE(p_is_bot_suspected, FALSE) THEN 'scanner_or_bot' ELSE 'human_suspected' END;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF v_clean_slug IS NULL OR v_clean_slug !~ '^[A-Za-z0-9]{6,24}$' THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  -- Priority 1: Direct hit on immutable rule-version link slug
  SELECT * INTO v_vlink
    FROM public.instadm_rule_version_links
   WHERE slug = v_clean_slug;

  IF FOUND THEN
    IF v_vlink.is_active IS NOT TRUE THEN
      RETURN jsonb_build_object('found', false, 'deactivated', true);
    END IF;
    v_ws_id := v_vlink.workspace_id;
    v_rule_id := v_vlink.rule_id;
    v_vlink_id := v_vlink.id;
    v_link_id := v_vlink.tracked_link_id;
    v_dest_url := v_vlink.destination_url;

    IF v_link_id IS NOT NULL THEN
      SELECT * INTO v_link FROM public.instadm_tracked_links WHERE id = v_link_id;
      IF FOUND AND v_link.is_active IS NOT TRUE THEN
        RETURN jsonb_build_object('found', false, 'deactivated', true);
      END IF;
    END IF;
  ELSE
    -- Priority 2: Legacy/stable rule-level slug lookup, pinning to delivery's immutable rule_version snapshot if p_delivery_id exists
    SELECT * INTO v_link
      FROM public.instadm_tracked_links
     WHERE slug = v_clean_slug;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('found', false);
    END IF;
    IF v_link.is_active IS NOT TRUE THEN
      RETURN jsonb_build_object('found', false, 'deactivated', true);
    END IF;

    v_ws_id := v_link.workspace_id;
    v_rule_id := v_link.rule_id;
    v_link_id := v_link.id;
    v_dest_url := v_link.destination_url;
  END IF;

  IF p_delivery_id IS NOT NULL THEN
    SELECT * INTO v_deliv
      FROM public.instadm_deliveries d
     WHERE d.id = p_delivery_id
       AND d.rule_id = v_rule_id
       AND d.workspace_id = v_ws_id;
    IF FOUND THEN
      v_valid_delivery := v_deliv.id;
      IF v_vlink_id IS NULL AND v_deliv.rule_version_id IS NOT NULL AND v_link_id IS NOT NULL THEN
        SELECT * INTO v_vlink
          FROM public.instadm_rule_version_links rvl
         WHERE rvl.rule_version_id = v_deliv.rule_version_id
           AND rvl.tracked_link_id = v_link_id
           AND rvl.workspace_id = v_ws_id;
        IF FOUND THEN
          IF v_vlink.is_active IS NOT TRUE THEN
            RETURN jsonb_build_object('found', false, 'deactivated', true);
          END IF;
          v_vlink_id := v_vlink.id;
          v_dest_url := v_vlink.destination_url;
        END IF;
      END IF;
    END IF;
  END IF;

  IF v_link_id IS NOT NULL THEN
    INSERT INTO public.instadm_link_clicks (
      workspace_id, link_id, version_link_id, delivery_id, visitor_hash,
      is_bot_suspected, click_attribution_kind, clicked_at
    ) VALUES (
      v_ws_id,
      v_link_id,
      v_vlink_id,
      v_valid_delivery,
      COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_visitor_hash, '')), ''), 'anon'),
      COALESCE(p_is_bot_suspected, FALSE),
      v_attr_kind,
      v_now
    );
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'link_id', v_link_id,
    'version_link_id', v_vlink_id,
    'workspace_id', v_ws_id,
    'rule_id', v_rule_id,
    'destination_url', v_dest_url,
    'attributed_delivery_id', v_valid_delivery,
    'click_attribution_kind', v_attr_kind
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_register_tracked_link_click(TEXT, UUID, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_register_tracked_link_click(TEXT, UUID, TEXT, BOOLEAN) TO service_role;

-- 7.2 Atomic Rate-Limit Reservation V2 & Safe Release V2 (scope + attempt-bound)
CREATE OR REPLACE FUNCTION public.instadm_acquire_account_rate_slot_v2(
  p_connection_id UUID,
  p_delivery_id UUID DEFAULT NULL,
  p_action_id UUID DEFAULT NULL,
  p_scope_kind TEXT DEFAULT 'private_reply',
  p_max_per_hour INTEGER DEFAULT 750
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_scope TEXT := CASE WHEN p_scope_kind IN ('private_reply', 'direct_message', 'public_reply') THEN p_scope_kind ELSE 'private_reply' END;
  v_conn public.instagram_connections%ROWTYPE;
  v_live_enabled BOOLEAN := FALSE;
  v_dispatch_kill BOOLEAN := FALSE;
  v_global_kill BOOLEAN := FALSE;
  v_ceiling INTEGER;
  v_used INTEGER;
  v_oldest_exp TIMESTAMPTZ;
  v_retry_secs INTEGER;
  v_slot_id BIGINT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT
    COALESCE(pg_catalog.bool_or(is_enabled) FILTER (WHERE key = 'killswitch.instadm_global'), FALSE),
    COALESCE(pg_catalog.bool_or(is_enabled) FILTER (WHERE key = 'killswitch.automation_dispatch'), FALSE)
    INTO v_global_kill, v_dispatch_kill
    FROM public.feature_flags
   WHERE key IN ('killswitch.instadm_global', 'killswitch.automation_dispatch');

  IF v_global_kill OR v_dispatch_kill THEN
    RETURN jsonb_build_object('allowed', false, 'code', 'DISPATCH_KILLSWITCH_ACTIVE');
  END IF;

  SELECT * INTO v_conn
    FROM public.instagram_connections
   WHERE id = p_connection_id
   FOR UPDATE;

  IF NOT FOUND OR v_conn.disconnected_at IS NOT NULL OR v_conn.status <> 'connected' OR v_conn.is_paused = TRUE THEN
    RETURN jsonb_build_object('allowed', false, 'code', 'CONNECTION_NOT_ELIGIBLE');
  END IF;

  IF v_conn.cooldown_until IS NOT NULL AND v_conn.cooldown_until > v_now THEN
    v_retry_secs := GREATEST(1, COALESCE(pg_catalog.ceil(EXTRACT(EPOCH FROM (v_conn.cooldown_until - v_now)))::INTEGER, 60));
    RETURN jsonb_build_object(
      'allowed', false,
      'code', 'ACCOUNT_COOLDOWN_ACTIVE',
      'retry_after_seconds', v_retry_secs,
      'next_slot_at', v_conn.cooldown_until
    );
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

  SELECT pg_catalog.count(*)::INTEGER, pg_catalog.min(window_expires_at)
    INTO v_used, v_oldest_exp
    FROM private_integrations.instadm_rate_windows
   WHERE connection_id = p_connection_id
     AND provider_mode = v_conn.provider_mode
     AND scope_kind = v_scope
     AND released_at IS NULL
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
    connection_id, delivery_id, action_id, scope_kind, provider_mode, sent_at, window_expires_at
  ) VALUES (
    p_connection_id, p_delivery_id, p_action_id, v_scope, v_conn.provider_mode, v_now, v_now + INTERVAL '1 hour'
  )
  RETURNING id INTO v_slot_id;

  RETURN jsonb_build_object(
    'allowed', true,
    'slot_id', v_slot_id,
    'used', v_used + 1,
    'ceiling', v_ceiling
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_acquire_account_rate_slot_v2(UUID, UUID, UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_acquire_account_rate_slot_v2(UUID, UUID, UUID, TEXT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_release_account_rate_slot_v2(
  p_slot_id BIGINT DEFAULT NULL,
  p_connection_id UUID DEFAULT NULL,
  p_attempt_id UUID DEFAULT NULL,
  p_definitively_unsent BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_attempt private_integrations.instadm_send_attempts%ROWTYPE;
  v_target_id BIGINT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  -- Never refund rate quota unless guaranteed unsent (never for uncertain or accepted attempts)
  IF COALESCE(p_definitively_unsent, FALSE) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', true, 'released', false, 'code', 'RELEASE_BLOCKED_NOT_DEFINITIVE');
  END IF;

  IF p_attempt_id IS NOT NULL THEN
    SELECT * INTO v_attempt
      FROM private_integrations.instadm_send_attempts
     WHERE id = p_attempt_id;
    IF FOUND AND v_attempt.status IN ('dispatching', 'provider_accepted', 'outcome_unknown', 'reconciled_accepted') THEN
      RETURN jsonb_build_object('ok', true, 'released', false, 'code', 'RELEASE_BLOCKED_ATTEMPT_STATE');
    END IF;
  END IF;

  IF p_slot_id IS NOT NULL THEN
    UPDATE private_integrations.instadm_rate_windows
       SET released_at = v_now
     WHERE id = p_slot_id
       AND released_at IS NULL
    RETURNING id INTO v_target_id;
  ELSIF p_connection_id IS NOT NULL THEN
    SELECT rw.id INTO v_target_id
      FROM private_integrations.instadm_rate_windows rw
     WHERE rw.connection_id = p_connection_id
       AND rw.released_at IS NULL
       AND rw.window_expires_at > v_now
       AND (p_attempt_id IS NULL OR rw.attempt_id = p_attempt_id)
     ORDER BY rw.sent_at DESC, rw.id DESC
     LIMIT 1
     FOR UPDATE;

    IF v_target_id IS NOT NULL THEN
      UPDATE private_integrations.instadm_rate_windows
         SET released_at = v_now
       WHERE id = v_target_id;
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true, 'released', v_target_id IS NOT NULL, 'slot_id', v_target_id);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_release_account_rate_slot_v2(BIGINT, UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_release_account_rate_slot_v2(BIGINT, UUID, UUID, BOOLEAN) TO service_role;

-- 7.3 Claim Outbound Jobs V4 (safe against active/ambiguous/accepted leases + honors account cooldown)
CREATE OR REPLACE FUNCTION public.instadm_claim_outbound_jobs_v4(
  p_worker_id TEXT,
  p_provider_mode TEXT,
  p_batch_size INTEGER DEFAULT 10,
  p_lease_seconds INTEGER DEFAULT 60,
  p_hostname TEXT DEFAULT NULL
)
RETURNS TABLE(
  id UUID,
  delivery_id UUID,
  action_id UUID,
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
      JOIN public.instadm_deliveries d ON d.id = q.delivery_id
     WHERE conn.provider_mode = p_provider_mode
       AND (conn.cooldown_until IS NULL OR conn.cooldown_until <= v_now)
       AND d.status <> 'OUTCOME_UNKNOWN'
       AND (
         (q.status IN ('ready', 'delayed') AND q.available_at <= v_now)
         OR (
           q.status = 'leased'
           AND q.lease_expires_at <= v_now
           -- CRITICAL: Never reclaim expired leases that already initiated an external request or succeeded
           AND NOT EXISTS (
             SELECT 1 FROM private_integrations.instadm_send_attempts sa
              WHERE sa.job_id = q.id
                AND sa.status IN ('dispatching', 'provider_accepted', 'reconciled_accepted', 'outcome_unknown')
           )
         )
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
        AND d.status IN ('PLANNED', 'QUEUED')
  )
  SELECT
    cl.id,
    cl.delivery_id,
    cl.action_id,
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

REVOKE ALL ON FUNCTION public.instadm_claim_outbound_jobs_v4(TEXT, TEXT, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_claim_outbound_jobs_v4(TEXT, TEXT, INTEGER, INTEGER, TEXT) TO service_role;

-- 7.4 Plan Immutable Delivery + Action DAG + Enqueue
CREATE OR REPLACE FUNCTION public.instadm_plan_delivery_with_actions(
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
  p_eligibility_expires_at TIMESTAMPTZ DEFAULT NULL,
  p_provider_capabilities JSONB DEFAULT '{}'::jsonb,
  p_planned_public_reply_text TEXT DEFAULT NULL,
  p_planned_public_reply_variant_index INTEGER DEFAULT NULL,
  p_primary_action_kind TEXT DEFAULT 'content_dm',
  p_primary_step_tag TEXT DEFAULT 'start',
  p_primary_payload JSONB DEFAULT '{}'::jsonb,
  p_has_gate BOOLEAN DEFAULT FALSE,
  p_has_follow_gate BOOLEAN DEFAULT FALSE,
  p_final_payload JSONB DEFAULT '{}'::jsonb,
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
  v_primary_action_id UUID;
  v_final_action_id UUID := NULL;
  v_pub_action_id UUID := NULL;
  v_job_id UUID;
  v_claimed_rule UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_primary_action_kind NOT IN ('opening_dm', 'follow_gate_dm', 'content_dm') THEN
    RAISE EXCEPTION 'Invalid p_primary_action_kind: %', p_primary_action_kind USING ERRCODE = '22023';
  END IF;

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
      RETURN jsonb_build_object('ok', true, 'duplicate', false, 'skipped', true, 'reason', 'ONCE_PER_CONTACT');
    END IF;
  END IF;

  INSERT INTO public.instadm_deliveries (
    workspace_id, connection_id, rule_id, rule_version_id, inbound_event_id,
    contact_id, contact_external_id, trigger_kind, external_event_id, dedup_key,
    stage, status, matched_keyword, trigger_text, rendered_payload,
    continuation_generation, messaging_eligibility_expires_at,
    planned_public_reply_text, planned_public_reply_variant_index,
    provider_capabilities, scheduled_at, created_at, updated_at
  ) VALUES (
    p_workspace_id, p_connection_id, p_rule_id, p_rule_version_id, p_inbound_event_id,
    p_contact_id, p_contact_external_id, p_trigger_kind, p_external_event_id, p_dedup_key,
    'PENDING', 'QUEUED', p_matched_keyword, pg_catalog.left(COALESCE(p_trigger_text, ''), 2200),
    COALESCE(p_primary_payload, '{}'::jsonb), 0, p_eligibility_expires_at,
    p_planned_public_reply_text, p_planned_public_reply_variant_index,
    COALESCE(p_provider_capabilities, '{}'::jsonb), v_sched, v_now, v_now
  )
  ON CONFLICT (dedup_key) DO NOTHING
  RETURNING id INTO v_delivery_id;

  IF v_delivery_id IS NULL THEN
    IF v_claimed_rule IS NOT NULL THEN
      DELETE FROM public.instadm_once_per_contact
       WHERE rule_id = p_rule_id AND contact_id = p_contact_id AND delivery_id IS NULL;
    END IF;
    RETURN jsonb_build_object('ok', true, 'duplicate', true, 'skipped', false, 'code', 'DUPLICATE_DELIVERY');
  END IF;

  IF v_claimed_rule IS NOT NULL THEN
    UPDATE public.instadm_once_per_contact
       SET delivery_id = v_delivery_id
     WHERE rule_id = p_rule_id AND contact_id = p_contact_id AND delivery_id IS NULL;
  END IF;

  -- Primary planned READY action
  INSERT INTO public.instadm_delivery_actions (
    delivery_id, workspace_id, attempt_number, action_kind, idempotency_key,
    outcome, action_state, depends_on_action_id, continuation_generation,
    action_payload, eligibility_expires_at, step_tag, request_summary, created_at
  ) VALUES (
    v_delivery_id, p_workspace_id, 1, p_primary_action_kind,
    'plan:' || v_delivery_id::text || ':' || p_primary_action_kind || ':0',
    'in_flight', 'READY', NULL, 0,
    COALESCE(p_primary_payload, '{}'::jsonb), p_eligibility_expires_at,
    COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_primary_step_tag, '')), ''), 'start'),
    jsonb_build_object('planned', true), v_now
  )
  RETURNING id INTO v_primary_action_id;

  -- Blocked final content action when gated
  IF COALESCE(p_has_gate, FALSE) OR COALESCE(p_has_follow_gate, FALSE) THEN
    INSERT INTO public.instadm_delivery_actions (
      delivery_id, workspace_id, attempt_number, action_kind, idempotency_key,
      outcome, action_state, depends_on_action_id, continuation_generation,
      action_payload, eligibility_expires_at, step_tag, request_summary, created_at
    ) VALUES (
      v_delivery_id, p_workspace_id, 1, 'content_dm',
      'plan:' || v_delivery_id::text || ':content_dm:gated',
      'in_flight', 'BLOCKED', v_primary_action_id, 1,
      COALESCE(p_final_payload, '{}'::jsonb), p_eligibility_expires_at,
      'content', jsonb_build_object('planned', true, 'gated', true), v_now
    )
    RETURNING id INTO v_final_action_id;
  END IF;

  -- Blocked independent public reply action when comment trigger has public reply configured
  IF p_trigger_kind = 'comment' AND p_planned_public_reply_text IS NOT NULL AND pg_catalog.btrim(p_planned_public_reply_text) <> '' THEN
    INSERT INTO public.instadm_delivery_actions (
      delivery_id, workspace_id, attempt_number, action_kind, idempotency_key,
      outcome, action_state, depends_on_action_id, continuation_generation,
      action_payload, eligibility_expires_at, step_tag, request_summary, created_at
    ) VALUES (
      v_delivery_id, p_workspace_id, 1, 'public_reply',
      'plan:' || v_delivery_id::text || ':public_reply:0',
      'in_flight', 'BLOCKED', v_primary_action_id, 0,
      jsonb_build_object('commentId', p_external_event_id, 'text', p_planned_public_reply_text),
      p_eligibility_expires_at, 'public_reply',
      jsonb_build_object('planned', true, 'independent', true), v_now
    )
    RETURNING id INTO v_pub_action_id;
  END IF;

  INSERT INTO private_integrations.instadm_outbound_queue (
    delivery_id, action_id, workspace_id, connection_id, idempotency_key,
    job_kind, job_context, status, available_at, created_at, updated_at
  ) VALUES (
    v_delivery_id, v_primary_action_id, p_workspace_id, p_connection_id,
    'start:' || v_delivery_id::text,
    'start', jsonb_build_object('action_id', v_primary_action_id), 'ready', v_sched, v_now, v_now
  )
  RETURNING id INTO v_job_id;

  RETURN jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'skipped', false,
    'delivery_id', v_delivery_id,
    'primary_action_id', v_primary_action_id,
    'final_action_id', v_final_action_id,
    'public_reply_action_id', v_pub_action_id,
    'job_id', v_job_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_plan_delivery_with_actions(
  UUID, UUID, UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TIMESTAMPTZ, JSONB, TEXT, INTEGER, TEXT, TEXT, JSONB, BOOLEAN, BOOLEAN, JSONB, TIMESTAMPTZ
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_plan_delivery_with_actions(
  UUID, UUID, UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TIMESTAMPTZ, JSONB, TEXT, INTEGER, TEXT, TEXT, JSONB, BOOLEAN, BOOLEAN, JSONB, TIMESTAMPTZ
) TO service_role;

-- 7.5 Atomic Pre-Dispatch Send Attempt & Rate Reservation
CREATE OR REPLACE FUNCTION public.instadm_reserve_outbound_dispatch(
  p_job_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_action_kind TEXT,
  p_step_tag TEXT DEFAULT 'default',
  p_action_payload JSONB DEFAULT '{}'::jsonb,
  p_request_digest TEXT DEFAULT '',
  p_scope_kind TEXT DEFAULT 'direct_message',
  p_max_per_hour INTEGER DEFAULT 750,
  p_require_rate_slot BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_job private_integrations.instadm_outbound_queue%ROWTYPE;
  v_deliv public.instadm_deliveries%ROWTYPE;
  v_conn public.instagram_connections%ROWTYPE;
  v_action public.instadm_delivery_actions%ROWTYPE;
  v_dep_state TEXT;
  v_attempt_id UUID;
  v_attempt_num INTEGER;
  v_next_action_attempt INTEGER;
  v_slot_res JSONB;
  v_slot_id BIGINT := NULL;
  v_action_id UUID;
  v_idem TEXT;
  v_global_kill BOOLEAN := FALSE;
  v_dispatch_kill BOOLEAN := FALSE;
  v_live_enabled BOOLEAN := FALSE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  -- Consistent lock order: queue_job -> delivery -> connection -> action
  SELECT * INTO v_job
    FROM private_integrations.instadm_outbound_queue
   WHERE id = p_job_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_job.status <> 'leased'
     OR v_job.lease_owner IS DISTINCT FROM p_worker_id
     OR v_job.lease_token IS DISTINCT FROM p_lease_token
     OR v_job.fence_token IS DISTINCT FROM p_fence_token
     OR v_job.lease_expires_at <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'reserved', false, 'code', 'LEASE_FENCE_LOST');
  END IF;

  SELECT * INTO v_deliv
    FROM public.instadm_deliveries
   WHERE id = v_job.delivery_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reserved', false, 'code', 'DELIVERY_NOT_FOUND');
  END IF;

  IF v_deliv.status = 'OUTCOME_UNKNOWN' THEN
    RETURN jsonb_build_object('ok', false, 'reserved', false, 'code', 'OUTCOME_UNKNOWN_LOCKED');
  END IF;

  IF v_deliv.status IN ('CANCELED', 'FAILED', 'SKIPPED', 'SUPPRESSED', 'EXPIRED') THEN
    RETURN jsonb_build_object('ok', false, 'reserved', false, 'code', 'DELIVERY_TERMINAL', 'delivery_status', v_deliv.status);
  END IF;

  IF v_deliv.messaging_eligibility_expires_at IS NOT NULL AND v_deliv.messaging_eligibility_expires_at <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'reserved', false, 'code', 'MESSAGING_ELIGIBILITY_EXPIRED');
  END IF;

  -- Revalidate kill switches & account posture
  SELECT
    COALESCE(pg_catalog.bool_or(is_enabled) FILTER (WHERE key = 'killswitch.instadm_global'), FALSE),
    COALESCE(pg_catalog.bool_or(is_enabled) FILTER (WHERE key = 'killswitch.automation_dispatch'), FALSE)
    INTO v_global_kill, v_dispatch_kill
    FROM public.feature_flags
   WHERE key IN ('killswitch.instadm_global', 'killswitch.automation_dispatch');

  IF v_global_kill OR v_dispatch_kill THEN
    RETURN jsonb_build_object('ok', false, 'reserved', false, 'code', 'DISPATCH_KILLSWITCH_ACTIVE', 'defer', true);
  END IF;

  SELECT * INTO v_conn
    FROM public.instagram_connections
   WHERE id = v_deliv.connection_id
   FOR UPDATE;

  IF NOT FOUND OR v_conn.disconnected_at IS NOT NULL OR v_conn.status <> 'connected' OR v_conn.is_paused = TRUE THEN
    RETURN jsonb_build_object('ok', false, 'reserved', false, 'code', 'CHANNEL_INACTIVE');
  END IF;

  IF v_conn.provider_mode = 'live' THEN
    SELECT COALESCE(pg_catalog.bool_or(is_enabled), FALSE)
      INTO v_live_enabled
      FROM public.feature_flags
     WHERE key = 'feature.instagram_automation_enabled';
    IF NOT v_live_enabled THEN
      RETURN jsonb_build_object('ok', false, 'reserved', false, 'code', 'AUTOMATION_DISABLED', 'defer', true);
    END IF;
  END IF;

  -- Lock or locate target action row
  IF v_job.action_id IS NOT NULL THEN
    SELECT * INTO v_action
      FROM public.instadm_delivery_actions
     WHERE id = v_job.action_id AND delivery_id = v_deliv.id
     FOR UPDATE;
  ELSE
    SELECT * INTO v_action
      FROM public.instadm_delivery_actions
     WHERE delivery_id = v_deliv.id
       AND action_kind = p_action_kind
       AND step_tag = p_step_tag
     ORDER BY attempt_number ASC
     LIMIT 1
     FOR UPDATE;
  END IF;

  IF FOUND THEN
    v_action_id := v_action.id;

    IF v_action.action_state = 'PROVIDER_ACCEPTED' THEN
      RETURN jsonb_build_object('ok', false, 'reserved', false, 'code', 'ACTION_ALREADY_ACCEPTED', 'action_id', v_action_id);
    END IF;

    IF v_action.action_state = 'OUTCOME_UNKNOWN' THEN
      RETURN jsonb_build_object('ok', false, 'reserved', false, 'code', 'OUTCOME_UNKNOWN_LOCKED', 'action_id', v_action_id);
    END IF;

    IF v_action.action_state IN ('FAILED_PERMANENTLY', 'CANCELED') THEN
      RETURN jsonb_build_object('ok', false, 'reserved', false, 'code', 'ACTION_TERMINAL', 'action_id', v_action_id);
    END IF;

    IF v_action.depends_on_action_id IS NOT NULL THEN
      SELECT action_state INTO v_dep_state
        FROM public.instadm_delivery_actions
       WHERE id = v_action.depends_on_action_id;
      IF v_dep_state IS DISTINCT FROM 'PROVIDER_ACCEPTED' THEN
        RETURN jsonb_build_object('ok', false, 'reserved', false, 'code', 'DEPENDENCY_NOT_SATISFIED', 'action_id', v_action_id);
      END IF;
    END IF;

    IF EXISTS (
      SELECT 1 FROM private_integrations.instadm_send_attempts sa
       WHERE sa.action_id = v_action_id
         AND sa.status IN ('reserved', 'dispatching', 'provider_accepted', 'reconciled_accepted', 'outcome_unknown')
    ) THEN
      RETURN jsonb_build_object('ok', false, 'reserved', false, 'code', 'SEND_ATTEMPT_ALREADY_ACTIVE_OR_DONE', 'action_id', v_action_id);
    END IF;
  ELSE
    SELECT COALESCE(pg_catalog.max(da.attempt_number), 0) + 1
      INTO v_next_action_attempt
      FROM public.instadm_delivery_actions da
     WHERE da.delivery_id = v_deliv.id
       AND da.action_kind = p_action_kind;

    INSERT INTO public.instadm_delivery_actions (
      delivery_id, workspace_id, attempt_number, action_kind, idempotency_key,
      outcome, action_state, continuation_generation, action_payload,
      eligibility_expires_at, step_tag, request_digest, created_at
    ) VALUES (
      v_deliv.id, v_deliv.workspace_id, v_next_action_attempt, p_action_kind,
      v_deliv.id::text || ':' || p_action_kind || ':' || COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_step_tag, '')), ''), 'default') || ':a' || v_next_action_attempt::text,
      'in_flight', 'READY', v_deliv.continuation_generation,
      COALESCE(p_action_payload, '{}'::jsonb), v_deliv.messaging_eligibility_expires_at,
      COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_step_tag, '')), ''), 'default'),
      NULLIF(pg_catalog.btrim(COALESCE(p_request_digest, '')), ''), v_now
    )
    RETURNING * INTO v_action;
    v_action_id := v_action.id;
  END IF;

  -- Acquire rolling hourly rate limit slot inside same reservation transaction if requested
  IF COALESCE(p_require_rate_slot, FALSE) IS TRUE THEN
    v_slot_res := public.instadm_acquire_account_rate_slot_v2(
      v_deliv.connection_id,
      v_deliv.id,
      v_action_id,
      COALESCE(p_scope_kind, 'private_reply'),
      COALESCE(p_max_per_hour, 750)
    );
    IF COALESCE((v_slot_res->>'allowed')::boolean, FALSE) IS NOT TRUE THEN
      RETURN jsonb_build_object(
        'ok', false,
        'reserved', false,
        'rate_limited', TRUE,
        'code', COALESCE(v_slot_res->>'code', 'HOURLY_RATE_LIMIT_REACHED'),
        'retry_after_seconds', COALESCE((v_slot_res->>'retry_after_seconds')::integer, 60),
        'next_slot_at', v_slot_res->>'next_slot_at',
        'action_id', v_action_id
      );
    END IF;
    v_slot_id := (v_slot_res->>'slot_id')::bigint;
  END IF;

  SELECT COALESCE(pg_catalog.max(attempt_number), 0) + 1
    INTO v_attempt_num
    FROM private_integrations.instadm_send_attempts
   WHERE action_id = v_action_id;

  v_idem := 'sa:' || v_action_id::text || ':a' || v_attempt_num::text;

  INSERT INTO private_integrations.instadm_send_attempts (
    workspace_id, connection_id, provider_mode, delivery_id, action_id, job_id,
    attempt_number, action_kind, idempotency_key, request_digest,
    worker_id, lease_token, fence_token, status, rate_slot_id, reserved_at
  ) VALUES (
    v_deliv.workspace_id, v_deliv.connection_id, v_conn.provider_mode,
    v_deliv.id, v_action_id, v_job.id,
    v_attempt_num, p_action_kind, v_idem,
    COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_request_digest, '')), ''), v_idem),
    p_worker_id, p_lease_token, p_fence_token, 'reserved', v_slot_id, v_now
  )
  RETURNING id INTO v_attempt_id;

  IF v_slot_id IS NOT NULL THEN
    UPDATE private_integrations.instadm_rate_windows
       SET attempt_id = v_attempt_id
     WHERE id = v_slot_id;
  END IF;

  UPDATE public.instadm_delivery_actions
     SET action_state = 'RESERVED',
         outcome = 'in_flight',
         action_payload = CASE
           WHEN p_action_payload IS NOT NULL AND p_action_payload <> '{}'::jsonb AND action_payload = '{}'::jsonb
             THEN p_action_payload
           ELSE action_payload
         END,
         request_digest = COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_request_digest, '')), ''), request_digest)
   WHERE id = v_action_id;

  UPDATE private_integrations.instadm_outbound_queue
     SET action_id = v_action_id,
         updated_at = v_now
   WHERE id = v_job.id
     AND action_id IS NULL;

  RETURN jsonb_build_object(
    'ok', true,
    'reserved', true,
    'attempt_id', v_attempt_id,
    'attempt_number', v_attempt_num,
    'action_id', v_action_id,
    'rate_slot_id', v_slot_id,
    'delivery_generation', v_deliv.continuation_generation,
    'idempotency_key', v_idem
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_reserve_outbound_dispatch(
  UUID, TEXT, UUID, BIGINT, TEXT, TEXT, JSONB, TEXT, TEXT, INTEGER, BOOLEAN
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_reserve_outbound_dispatch(
  UUID, TEXT, UUID, BIGINT, TEXT, TEXT, JSONB, TEXT, TEXT, INTEGER, BOOLEAN
) TO service_role;

-- 7.6 Final Immediate Pre-Send Promotion ('reserved' -> 'dispatching')
CREATE OR REPLACE FUNCTION public.instadm_mark_dispatch_started(
  p_attempt_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_attempt private_integrations.instadm_send_attempts%ROWTYPE;
  v_deliv public.instadm_deliveries%ROWTYPE;
  v_conn public.instagram_connections%ROWTYPE;
  v_global_kill BOOLEAN := FALSE;
  v_dispatch_kill BOOLEAN := FALSE;
  v_live_enabled BOOLEAN := FALSE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_attempt
    FROM private_integrations.instadm_send_attempts
   WHERE id = p_attempt_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'started', false, 'code', 'ATTEMPT_NOT_FOUND');
  END IF;

  IF v_attempt.status <> 'reserved' THEN
    RETURN jsonb_build_object('ok', false, 'started', false, 'code', 'INVALID_ATTEMPT_STATE', 'status', v_attempt.status);
  END IF;

  IF v_attempt.worker_id IS DISTINCT FROM p_worker_id
     OR v_attempt.lease_token IS DISTINCT FROM p_lease_token
     OR v_attempt.fence_token IS DISTINCT FROM p_fence_token THEN
    RETURN jsonb_build_object('ok', false, 'started', false, 'code', 'LEASE_FENCE_LOST');
  END IF;

  SELECT * INTO v_deliv FROM public.instadm_deliveries WHERE id = v_attempt.delivery_id FOR UPDATE;
  SELECT * INTO v_conn FROM public.instagram_connections WHERE id = v_attempt.connection_id FOR UPDATE;

  SELECT
    COALESCE(pg_catalog.bool_or(is_enabled) FILTER (WHERE key = 'killswitch.instadm_global'), FALSE),
    COALESCE(pg_catalog.bool_or(is_enabled) FILTER (WHERE key = 'killswitch.automation_dispatch'), FALSE)
    INTO v_global_kill, v_dispatch_kill
    FROM public.feature_flags
   WHERE key IN ('killswitch.instadm_global', 'killswitch.automation_dispatch');

  v_live_enabled := TRUE;
  IF v_conn.provider_mode = 'live' THEN
    SELECT COALESCE(pg_catalog.bool_or(is_enabled), FALSE)
      INTO v_live_enabled
      FROM public.feature_flags
     WHERE key = 'feature.instagram_automation_enabled';
  END IF;

  IF v_global_kill OR v_dispatch_kill OR NOT v_live_enabled OR v_conn.is_paused OR v_conn.disconnected_at IS NOT NULL OR v_conn.status <> 'connected'
     OR (v_deliv.messaging_eligibility_expires_at IS NOT NULL AND v_deliv.messaging_eligibility_expires_at <= v_now) THEN
    -- Abort cleanly BEFORE external call; refund slot if reserved
    UPDATE private_integrations.instadm_send_attempts
       SET status = 'canceled',
           provider_outcome = 'pre_send_aborted',
           completed_at = v_now,
           sanitized_summary = 'Aborted cleanly at final pre-dispatch gate.'
     WHERE id = v_attempt.id;

    UPDATE public.instadm_delivery_actions
       SET action_state = CASE
             WHEN (v_deliv.messaging_eligibility_expires_at IS NOT NULL AND v_deliv.messaging_eligibility_expires_at <= v_now)
               THEN 'FAILED_PERMANENTLY'
             ELSE 'DEFERRED'
           END,
           completed_at = v_now
     WHERE id = v_attempt.action_id;

    IF v_attempt.rate_slot_id IS NOT NULL THEN
      PERFORM public.instadm_release_account_rate_slot_v2(v_attempt.rate_slot_id, NULL, NULL, TRUE);
    END IF;

    RETURN jsonb_build_object(
      'ok', false,
      'started', false,
      'aborted_before_send', TRUE,
      'code', CASE
        WHEN v_deliv.messaging_eligibility_expires_at IS NOT NULL AND v_deliv.messaging_eligibility_expires_at <= v_now THEN 'MESSAGING_ELIGIBILITY_EXPIRED'
        WHEN v_global_kill OR v_dispatch_kill THEN 'DISPATCH_KILLSWITCH_ACTIVE'
        WHEN NOT v_live_enabled THEN 'AUTOMATION_DISABLED'
        ELSE 'CHANNEL_INACTIVE'
      END
    );
  END IF;

  UPDATE private_integrations.instadm_send_attempts
     SET status = 'dispatching',
         dispatching_at = v_now
   WHERE id = v_attempt.id;

  UPDATE public.instadm_delivery_actions
     SET action_state = 'DISPATCHING',
         outcome = 'in_flight'
   WHERE id = v_attempt.action_id;

  RETURN jsonb_build_object('ok', true, 'started', true, 'attempt_id', v_attempt.id);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_mark_dispatch_started(UUID, TEXT, UUID, BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_mark_dispatch_started(UUID, TEXT, UUID, BIGINT) TO service_role;

-- 7.7 Persist Authoritative Dispatch Outcome + Dependent Next-Action Unblock / Postback Promotion
CREATE OR REPLACE FUNCTION public.instadm_record_dispatch_outcome(
  p_attempt_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_provider_outcome TEXT,
  p_next_delivery_status TEXT DEFAULT NULL,
  p_next_delivery_stage TEXT DEFAULT NULL,
  p_provider_message_id TEXT DEFAULT NULL,
  p_http_status INTEGER DEFAULT NULL,
  p_error_code TEXT DEFAULT NULL,
  p_error_subcode TEXT DEFAULT NULL,
  p_error_message TEXT DEFAULT NULL,
  p_retry_after_seconds INTEGER DEFAULT 30,
  p_cooldown_seconds INTEGER DEFAULT NULL,
  p_increment_follow_prompts BOOLEAN DEFAULT FALSE,
  p_public_reply_sent_at TIMESTAMPTZ DEFAULT NULL,
  p_public_reply_error TEXT DEFAULT NULL,
  p_rendered_payload JSONB DEFAULT NULL,
  p_allow_late_acceptance_save BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_attempt private_integrations.instadm_send_attempts%ROWTYPE;
  v_job private_integrations.instadm_outbound_queue%ROWTYPE;
  v_deliv public.instadm_deliveries%ROWTYPE;
  v_action public.instadm_delivery_actions%ROWTYPE;
  v_backoff INTEGER := LEAST(GREATEST(COALESCE(p_retry_after_seconds, 30), 1), 3600);
  v_def_unsent BOOLEAN := FALSE;
  v_next_deliv_status TEXT;
  v_next_deliv_stage TEXT;
  v_pub_action public.instadm_delivery_actions%ROWTYPE;
  v_pub_job_id UUID := NULL;
  v_pending_tap JSONB;
  v_postback_job_id UUID := NULL;
  v_next_tap_gen INTEGER := NULL;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_attempt
    FROM private_integrations.instadm_send_attempts
   WHERE id = p_attempt_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ATTEMPT_NOT_FOUND');
  END IF;

  IF v_attempt.job_id IS NOT NULL THEN
    SELECT * INTO v_job
      FROM private_integrations.instadm_outbound_queue
     WHERE id = v_attempt.job_id
     FOR UPDATE;
  END IF;

  IF NOT (
    p_allow_late_acceptance_save IS TRUE
    AND p_provider_outcome = 'confirmed_acceptance'
    AND v_attempt.status IN ('dispatching', 'outcome_unknown')
    AND v_attempt.worker_id IS NOT DISTINCT FROM p_worker_id
    AND v_attempt.lease_token IS NOT DISTINCT FROM p_lease_token
  ) THEN
    IF v_job.id IS NULL
       OR v_job.status <> 'leased'
       OR v_job.lease_owner IS DISTINCT FROM p_worker_id
       OR v_job.lease_token IS DISTINCT FROM p_lease_token
       OR v_job.fence_token IS DISTINCT FROM p_fence_token THEN
      RETURN jsonb_build_object('ok', false, 'code', 'LEASE_FENCE_LOST');
    END IF;
  END IF;

  SELECT * INTO v_deliv FROM public.instadm_deliveries WHERE id = v_attempt.delivery_id FOR UPDATE;
  SELECT * INTO v_action FROM public.instadm_delivery_actions WHERE id = v_attempt.action_id FOR UPDATE;

  -- CONFIRMED PROVIDER ACCEPTANCE (distinct from recipient read/seen receipt)
  IF p_provider_outcome = 'confirmed_acceptance' THEN
    UPDATE private_integrations.instadm_send_attempts
       SET status = CASE WHEN p_allow_late_acceptance_save AND v_attempt.status = 'outcome_unknown' THEN 'reconciled_accepted' ELSE 'provider_accepted' END,
           provider_outcome = 'confirmed_acceptance',
           provider_message_id = COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_provider_message_id, '')), ''), provider_message_id),
           http_status = COALESCE(p_http_status, 200),
           completed_at = v_now,
           reconciled_at = CASE WHEN p_allow_late_acceptance_save AND v_attempt.status = 'outcome_unknown' THEN v_now ELSE reconciled_at END,
           reconciled_reason = CASE WHEN p_allow_late_acceptance_save AND v_attempt.status = 'outcome_unknown' THEN 'late_confirmed_provider_acceptance_persisted' ELSE reconciled_reason END,
           sanitized_summary = COALESCE(pg_catalog.left(p_error_message, 500), 'Provider confirmed acceptance.')
     WHERE id = v_attempt.id;

    UPDATE public.instadm_delivery_actions
       SET action_state = 'PROVIDER_ACCEPTED',
           outcome = 'accepted',
           http_status = COALESCE(p_http_status, 200),
           provider_message_id = COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_provider_message_id, '')), ''), provider_message_id),
           provider_accepted_at = COALESCE(provider_accepted_at, v_now),
           completed_at = COALESCE(completed_at, v_now)
     WHERE id = v_action.id;

    IF v_attempt.rate_slot_id IS NOT NULL THEN
      UPDATE private_integrations.instadm_rate_windows
         SET finalized_at = v_now
       WHERE id = v_attempt.rate_slot_id;
    END IF;

    IF v_action.action_kind = 'public_reply' THEN
      UPDATE public.instadm_deliveries
         SET public_reply_sent_at = COALESCE(p_public_reply_sent_at, v_now),
             public_reply_error = NULL,
             updated_at = v_now
       WHERE id = v_deliv.id;
    ELSE
      v_next_deliv_status := COALESCE(p_next_delivery_status, 'SENT');
      v_next_deliv_stage := COALESCE(p_next_delivery_stage, 'COMPLETED');

      UPDATE public.instadm_deliveries
         SET status = v_next_deliv_status,
             stage = v_next_deliv_stage,
             follow_prompts = CASE WHEN COALESCE(p_increment_follow_prompts, FALSE) THEN follow_prompts + 1 ELSE follow_prompts END,
             provider_message_id = COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_provider_message_id, '')), ''), provider_message_id),
             delivery_confirmation = 'provider_accepted_not_read_receipt',
             sent_at = CASE WHEN v_next_deliv_status = 'SENT' THEN COALESCE(sent_at, v_now) ELSE sent_at END,
             public_reply_sent_at = COALESCE(p_public_reply_sent_at, public_reply_sent_at),
             public_reply_error = COALESCE(pg_catalog.left(p_public_reply_error, 500), public_reply_error),
             rendered_payload = COALESCE(p_rendered_payload, rendered_payload),
             last_error_code = NULL,
             last_error_message = NULL,
             attempt_count = attempt_count + 1,
             updated_at = v_now
       WHERE id = v_deliv.id
       RETURNING * INTO v_deliv;

      -- Unblock & enqueue independent public_reply action if planned behind this initial action
      SELECT * INTO v_pub_action
        FROM public.instadm_delivery_actions da
       WHERE da.delivery_id = v_deliv.id
         AND da.action_kind = 'public_reply'
         AND da.depends_on_action_id = v_action.id
         AND da.action_state = 'BLOCKED'
       LIMIT 1
       FOR UPDATE;

      IF FOUND THEN
        UPDATE public.instadm_delivery_actions
           SET action_state = 'READY'
         WHERE id = v_pub_action.id;

        INSERT INTO private_integrations.instadm_outbound_queue (
          delivery_id, action_id, workspace_id, connection_id, idempotency_key,
          job_kind, job_context, status, available_at, created_at, updated_at
        ) VALUES (
          v_deliv.id, v_pub_action.id, v_deliv.workspace_id, v_deliv.connection_id,
          'action:' || v_pub_action.id::text,
          'public_reply', jsonb_build_object('action_id', v_pub_action.id),
          'ready', v_now, v_now, v_now
        )
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING id INTO v_pub_job_id;
      END IF;

      -- Handle early-interaction race buffer if user tapped while gate acceptance was committing
      IF v_deliv.status = 'AWAITING_RESPONSE' AND v_deliv.pending_continuation IS NOT NULL THEN
        v_pending_tap := v_deliv.pending_continuation;
        IF COALESCE((v_pending_tap->>'generation')::integer, -1) = v_deliv.continuation_generation THEN
          v_next_tap_gen := v_deliv.continuation_generation + 1;
          UPDATE public.instadm_deliveries
             SET pending_continuation = NULL,
                 continuation_generation = v_next_tap_gen,
                 updated_at = v_now
           WHERE id = v_deliv.id
           RETURNING * INTO v_deliv;

          INSERT INTO private_integrations.instadm_outbound_queue (
            delivery_id, workspace_id, connection_id, idempotency_key,
            job_kind, job_context, status, available_at, created_at, updated_at
          ) VALUES (
            v_deliv.id, v_deliv.workspace_id, v_deliv.connection_id,
            'tap:' || v_deliv.id::text || ':gen:' || v_next_tap_gen::text,
            'postback',
            jsonb_build_object(
              'stage', v_deliv.stage,
              'follow_prompts', v_deliv.follow_prompts,
              'generation', v_next_tap_gen,
              'promoted_from_early_hold', true
            ),
            'ready', v_now, v_now, v_now
          )
          ON CONFLICT (idempotency_key) DO NOTHING
          RETURNING id INTO v_postback_job_id;
        END IF;
      END IF;
    END IF;

    IF v_job.id IS NOT NULL THEN
      UPDATE private_integrations.instadm_outbound_queue
         SET status = 'completed',
             lease_owner = NULL,
             lease_token = NULL,
             lease_expires_at = NULL,
             completed_at = v_now,
             updated_at = v_now
       WHERE id = v_job.id;

      UPDATE private_integrations.instadm_worker_leases
         SET processed_count = processed_count + 1,
             last_heartbeat_at = v_now
       WHERE worker_id = p_worker_id;
    END IF;

    RETURN jsonb_build_object(
      'ok', true,
      'outcome', 'confirmed_acceptance',
      'delivery_status', v_deliv.status,
      'public_reply_job_id', v_pub_job_id,
      'promoted_early_postback_job_id', v_postback_job_id,
      'promoted_early_postback_generation', v_next_tap_gen
    );
  END IF;

  -- OUTCOME UNKNOWN (never auto-retry, never release rate limit or once_per_contact)
  IF p_provider_outcome = 'outcome_unknown' THEN
    UPDATE private_integrations.instadm_send_attempts
       SET status = 'outcome_unknown',
           provider_outcome = 'outcome_unknown',
           http_status = p_http_status,
           provider_error_code = pg_catalog.left(COALESCE(p_error_code, 'META_OUTCOME_UNKNOWN'), 120),
           provider_error_subcode = pg_catalog.left(p_error_subcode, 120),
           sanitized_summary = pg_catalog.left(COALESCE(p_error_message, 'Uncertain external response outcome.'), 500),
           completed_at = v_now
     WHERE id = v_attempt.id;

    UPDATE public.instadm_delivery_actions
       SET action_state = 'OUTCOME_UNKNOWN',
           outcome = 'outcome_unknown',
           http_status = p_http_status,
           provider_error_code = pg_catalog.left(COALESCE(p_error_code, 'META_OUTCOME_UNKNOWN'), 120),
           provider_error_subcode = pg_catalog.left(p_error_subcode, 120),
           response_summary = pg_catalog.left(COALESCE(p_error_message, ''), 500),
           outcome_unknown_at = v_now,
           completed_at = v_now
     WHERE id = v_action.id;

    IF v_action.action_kind = 'public_reply' THEN
      UPDATE public.instadm_deliveries
         SET public_reply_error = pg_catalog.left(COALESCE(p_error_message, 'Public reply outcome unknown.'), 500),
             updated_at = v_now
       WHERE id = v_deliv.id;
    ELSE
      UPDATE public.instadm_deliveries
         SET status = 'OUTCOME_UNKNOWN',
             last_error_code = pg_catalog.left(COALESCE(p_error_code, 'OUTCOME_UNKNOWN'), 120),
             last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
             attempt_count = attempt_count + 1,
             updated_at = v_now
       WHERE id = v_deliv.id
       RETURNING * INTO v_deliv;
    END IF;

    IF v_job.id IS NOT NULL THEN
      UPDATE private_integrations.instadm_outbound_queue
         SET status = 'outcome_unknown',
             lease_owner = NULL,
             lease_token = NULL,
             lease_expires_at = NULL,
             last_error_code = pg_catalog.left(COALESCE(p_error_code, 'OUTCOME_UNKNOWN'), 120),
             last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
             outcome_unknown_at = v_now,
             updated_at = v_now
       WHERE id = v_job.id;
    END IF;

    RETURN jsonb_build_object('ok', true, 'outcome', 'outcome_unknown', 'delivery_status', v_deliv.status);
  END IF;

  -- DEFINITIVE REJECTIONS (retryable vs permanent)
  v_def_unsent := p_provider_outcome IN (
    'definitive_rejection', 'retryable_rejection', 'auth_failure',
    'permission_failure', 'rate_limited', 'window_closed',
    'invalid_recipient_or_media', 'unsupported_action',
    'pre_send_aborted', 'expired_eligibility'
  );

  IF v_attempt.rate_slot_id IS NOT NULL AND v_def_unsent THEN
    PERFORM public.instadm_release_account_rate_slot_v2(v_attempt.rate_slot_id, NULL, v_attempt.id, TRUE);
  END IF;

  IF p_provider_outcome = 'rate_limited' AND p_cooldown_seconds IS NOT NULL AND p_cooldown_seconds > 0 THEN
    UPDATE public.instagram_connections
       SET cooldown_until = GREATEST(COALESCE(cooldown_until, v_now), v_now + pg_catalog.make_interval(secs => LEAST(p_cooldown_seconds, 3600)::double precision)),
           cooldown_reason = pg_catalog.left(COALESCE(p_error_code, 'META_RATE_LIMITED'), 120),
           updated_at = v_now
     WHERE id = v_deliv.connection_id;
  END IF;

  UPDATE private_integrations.instadm_send_attempts
     SET status = CASE WHEN p_provider_outcome = 'pre_send_aborted' THEN 'canceled' ELSE 'definitive_failure' END,
         provider_outcome = p_provider_outcome,
         http_status = p_http_status,
         provider_error_code = pg_catalog.left(p_error_code, 120),
         provider_error_subcode = pg_catalog.left(p_error_subcode, 120),
         sanitized_summary = pg_catalog.left(COALESCE(p_error_message, ''), 500),
         completed_at = v_now
   WHERE id = v_attempt.id;

  IF p_provider_outcome IN ('retryable_rejection', 'rate_limited') AND (v_job.id IS NULL OR v_job.attempt_count < v_job.max_attempts) THEN
    UPDATE public.instadm_delivery_actions
       SET action_state = CASE WHEN p_provider_outcome = 'rate_limited' THEN 'DEFERRED' ELSE 'RETRY_SCHEDULED' END,
           outcome = CASE WHEN p_provider_outcome = 'rate_limited' THEN 'rate_limited' ELSE 'transient_error' END,
           http_status = p_http_status,
           provider_error_code = pg_catalog.left(p_error_code, 120),
           provider_error_subcode = pg_catalog.left(p_error_subcode, 120),
           response_summary = pg_catalog.left(COALESCE(p_error_message, ''), 500),
           retry_after_at = v_now + pg_catalog.make_interval(secs => v_backoff::double precision)
     WHERE id = v_action.id;

    IF v_job.id IS NOT NULL THEN
      UPDATE private_integrations.instadm_outbound_queue
         SET status = 'delayed',
             available_at = v_now + pg_catalog.make_interval(secs => v_backoff::double precision),
             lease_owner = NULL,
             lease_token = NULL,
             lease_expires_at = NULL,
             last_error_code = pg_catalog.left(COALESCE(p_error_code, 'RETRYABLE_REJECTION'), 120),
             last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
             updated_at = v_now
       WHERE id = v_job.id;
    END IF;

    IF v_action.action_kind <> 'public_reply' THEN
      UPDATE public.instadm_deliveries
         SET status = CASE WHEN v_deliv.status = 'AWAITING_RESPONSE' THEN 'AWAITING_RESPONSE' ELSE 'QUEUED' END,
             last_error_code = pg_catalog.left(p_error_code, 120),
             last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
             attempt_count = attempt_count + 1,
             updated_at = v_now
       WHERE id = v_deliv.id;
    ELSE
      UPDATE public.instadm_deliveries
         SET public_reply_error = pg_catalog.left(COALESCE(p_error_message, ''), 500),
             updated_at = v_now
       WHERE id = v_deliv.id;
    END IF;

    RETURN jsonb_build_object('ok', true, 'outcome', 'retry_scheduled', 'retry_after_seconds', v_backoff);
  END IF;

  -- Permanent failure or max retries exhausted -> dead letter / terminal action
  UPDATE public.instadm_delivery_actions
     SET action_state = CASE WHEN p_provider_outcome IN ('retryable_rejection', 'rate_limited') THEN 'DEAD_LETTERED' ELSE 'FAILED_PERMANENTLY' END,
         outcome = 'permanent_error',
         http_status = p_http_status,
         provider_error_code = pg_catalog.left(p_error_code, 120),
         provider_error_subcode = pg_catalog.left(p_error_subcode, 120),
         response_summary = pg_catalog.left(COALESCE(p_error_message, ''), 500),
         definitive_failure_at = v_now,
         dead_lettered_at = CASE WHEN p_provider_outcome IN ('retryable_rejection', 'rate_limited') THEN v_now ELSE dead_lettered_at END,
         completed_at = v_now
   WHERE id = v_action.id;

  IF v_job.id IS NOT NULL THEN
    UPDATE private_integrations.instadm_outbound_queue
       SET status = 'dead_letter',
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           last_error_code = pg_catalog.left(COALESCE(p_error_code, 'PERMANENT_FAILURE'), 120),
           last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
           dead_lettered_at = v_now,
           updated_at = v_now
     WHERE id = v_job.id;
  END IF;

  IF v_action.action_kind = 'public_reply' THEN
    -- Primary DM delivery stays intact (SENT / AWAITING_RESPONSE); record public_reply failure separately!
    UPDATE public.instadm_deliveries
       SET public_reply_error = pg_catalog.left(COALESCE(p_error_message, 'Public comment reply permanently failed.'), 500),
           updated_at = v_now
     WHERE id = v_deliv.id;
  ELSE
    v_next_deliv_status := CASE
      WHEN p_provider_outcome IN ('window_closed', 'expired_eligibility') THEN 'EXPIRED'
      ELSE 'FAILED'
    END;

    UPDATE public.instadm_deliveries
       SET status = v_next_deliv_status,
           stage = 'COMPLETED',
           last_error_code = pg_catalog.left(COALESCE(p_error_code, 'PERMANENT_FAILURE'), 120),
           last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
           failed_at = COALESCE(failed_at, v_now),
           attempt_count = attempt_count + 1,
           updated_at = v_now
     WHERE id = v_deliv.id
     RETURNING * INTO v_deliv;

    -- Cancel any still-blocked downstream actions cleanly
    UPDATE public.instadm_delivery_actions
       SET action_state = 'CANCELED',
           canceled_at = v_now,
           completed_at = v_now
     WHERE delivery_id = v_deliv.id
       AND action_state = 'BLOCKED';

    -- Release once_per_contact ONLY if no earlier external message was accepted for this delivery!
    IF v_deliv.rule_id IS NOT NULL AND v_deliv.contact_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.instadm_delivery_actions da2
          WHERE da2.delivery_id = v_deliv.id
            AND da2.action_state IN ('PROVIDER_ACCEPTED', 'OUTCOME_UNKNOWN')
       ) THEN
      DELETE FROM public.instadm_once_per_contact
       WHERE rule_id = v_deliv.rule_id
         AND contact_id = v_deliv.contact_id
         AND delivery_id = v_deliv.id;
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true, 'outcome', 'permanent_failure', 'delivery_status', v_deliv.status);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_record_dispatch_outcome(
  UUID, TEXT, UUID, BIGINT, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, INTEGER, INTEGER, BOOLEAN, TIMESTAMPTZ, TEXT, JSONB, BOOLEAN
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_record_dispatch_outcome(
  UUID, TEXT, UUID, BIGINT, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, INTEGER, INTEGER, BOOLEAN, TIMESTAMPTZ, TEXT, JSONB, BOOLEAN
) TO service_role;

-- 7.8 Safe Outbound Continuation V2 (Generation Guard + Early Interaction Race Buffer)
CREATE OR REPLACE FUNCTION public.instadm_record_postback_continuation_v2(
  p_workspace_id UUID,
  p_connection_id UUID,
  p_delivery_id UUID,
  p_sender_external_id TEXT,
  p_expected_generation INTEGER DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_deliv public.instadm_deliveries%ROWTYPE;
  v_active_attempt_status TEXT;
  v_existing_pb_job_id UUID;
  v_next_gen INTEGER;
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

  IF NOT FOUND OR v_deliv.contact_external_id IS DISTINCT FROM p_sender_external_id THEN
    RETURN jsonb_build_object('ok', false, 'enqueued', false, 'code', 'DELIVERY_OWNERSHIP_MISMATCH');
  END IF;

  IF v_deliv.messaging_eligibility_expires_at IS NOT NULL AND v_deliv.messaging_eligibility_expires_at <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'enqueued', false, 'code', 'MESSAGING_ELIGIBILITY_EXPIRED');
  END IF;

  IF p_expected_generation IS NOT NULL AND p_expected_generation <> v_deliv.continuation_generation THEN
    RETURN jsonb_build_object('ok', false, 'enqueued', false, 'code', 'STALE_CONTINUATION_GENERATION', 'current_generation', v_deliv.continuation_generation);
  END IF;

  -- Early interaction race hold: if gate DM acceptance/dispatch is still committing in PROCESSING
  IF v_deliv.status = 'PROCESSING' THEN
    SELECT sa.status INTO v_active_attempt_status
      FROM private_integrations.instadm_send_attempts sa
     WHERE sa.delivery_id = v_deliv.id
       AND sa.action_kind IN ('opening_dm', 'follow_gate_dm')
       AND sa.status IN ('dispatching', 'provider_accepted')
     ORDER BY sa.reserved_at DESC
     LIMIT 1;

    IF v_active_attempt_status IS NOT NULL THEN
      UPDATE public.instadm_deliveries
         SET pending_continuation = jsonb_build_object(
               'sender_external_id', p_sender_external_id,
               'generation', v_deliv.continuation_generation,
               'received_at', v_now
             ),
             updated_at = v_now
       WHERE id = v_deliv.id;

      RETURN jsonb_build_object(
        'ok', true,
        'enqueued', false,
        'held_early_interaction', TRUE,
        'generation', v_deliv.continuation_generation
      );
    END IF;
  END IF;

  IF v_deliv.status <> 'AWAITING_RESPONSE' OR v_deliv.stage NOT IN ('AWAITING_OPENING', 'AWAITING_FOLLOW') THEN
    RETURN jsonb_build_object('ok', false, 'enqueued', false, 'code', 'DELIVERY_NOT_AWAITING_RESPONSE', 'status', v_deliv.status);
  END IF;

  -- Collapse rapid concurrent double-taps on the same awaiting stage+prompts
  SELECT q.id INTO v_existing_pb_job_id
    FROM private_integrations.instadm_outbound_queue q
   WHERE q.delivery_id = v_deliv.id
     AND q.job_kind = 'postback'
     AND q.status IN ('ready', 'delayed', 'leased')
     AND COALESCE(q.job_context->>'stage', '') = v_deliv.stage
     AND COALESCE((q.job_context->>'follow_prompts')::integer, -1) = v_deliv.follow_prompts
   LIMIT 1;

  IF v_existing_pb_job_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'enqueued', false,
      'duplicate', true,
      'code', 'DUPLICATE_POSTBACK_IN_FLIGHT',
      'delivery_id', v_deliv.id,
      'job_id', v_existing_pb_job_id,
      'generation', v_deliv.continuation_generation
    );
  END IF;

  v_next_gen := v_deliv.continuation_generation + 1;
  v_idem := 'tap:' || v_deliv.id::text || ':gen:' || v_next_gen::text;

  INSERT INTO private_integrations.instadm_outbound_queue (
    delivery_id, workspace_id, connection_id, idempotency_key,
    job_kind, job_context, status, available_at, created_at, updated_at
  ) VALUES (
    v_deliv.id, p_workspace_id, p_connection_id, v_idem, 'postback',
    jsonb_build_object('stage', v_deliv.stage, 'follow_prompts', v_deliv.follow_prompts, 'generation', v_next_gen),
    'ready', v_now, v_now, v_now
  )
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id INTO v_job_id;

  IF v_job_id IS NOT NULL THEN
    UPDATE public.instadm_deliveries
       SET continuation_generation = v_next_gen,
           updated_at = v_now
     WHERE id = v_deliv.id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'enqueued', v_job_id IS NOT NULL,
    'duplicate', v_job_id IS NULL,
    'delivery_id', v_deliv.id,
    'job_id', v_job_id,
    'generation', v_next_gen
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_record_postback_continuation_v2(UUID, UUID, UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_record_postback_continuation_v2(UUID, UUID, UUID, TEXT, INTEGER) TO service_role;

-- 7.9 Safe Lease Reaper V3 (Isolates interrupted active/ambiguous outbound attempts into outcome_unknown!)
CREATE OR REPLACE FUNCTION public.instadm_reclaim_expired_leases_v3()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_in_res JSONB;
  v_row RECORD;
  v_attempt private_integrations.instadm_send_attempts%ROWTYPE;
  v_out_unknown INTEGER := 0;
  v_out_retry INTEGER := 0;
  v_out_dead INTEGER := 0;
  v_deliv public.instadm_deliveries%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  -- First handle inbound reclamation + lease marking safely via existing v2 for inbound
  WITH dead_in AS (
    UPDATE private_integrations.instadm_inbound_queue q
       SET status = 'dead_letter', lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
           dead_lettered_at = v_now,
           last_error_code = COALESCE(q.last_error_code, 'LEASE_EXPIRED_MAX_ATTEMPTS'),
           last_error_message = COALESCE(q.last_error_message, 'Worker lease expired at maximum retry attempts.'),
           updated_at = v_now
     WHERE q.status = 'leased' AND q.lease_expires_at <= v_now AND q.attempt_count >= q.max_attempts
     RETURNING q.inbound_event_id
  ),
  mark_failed AS (
    UPDATE public.instadm_inbound_events e SET status = 'failed', processed_at = v_now
      FROM dead_in d WHERE e.id = d.inbound_event_id
  ),
  retry_in AS (
    UPDATE private_integrations.instadm_inbound_queue q
       SET status = 'delayed', available_at = v_now + INTERVAL '5 seconds',
           lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
           last_error_code = COALESCE(q.last_error_code, 'LEASE_EXPIRED_RECLAIMED'),
           updated_at = v_now
     WHERE q.status = 'leased' AND q.lease_expires_at <= v_now AND q.attempt_count < q.max_attempts
     RETURNING q.inbound_event_id
  ),
  mark_queued AS (
    UPDATE public.instadm_inbound_events e SET status = 'queued', processed_at = NULL
      FROM retry_in r WHERE e.id = r.inbound_event_id
  )
  SELECT jsonb_build_object(
    'in_dead', (SELECT pg_catalog.count(*)::integer FROM dead_in),
    'in_retry', (SELECT pg_catalog.count(*)::integer FROM retry_in)
  ) INTO v_in_res;

  -- Now inspect every expired outbound lease carefully
  FOR v_row IN
    SELECT * FROM private_integrations.instadm_outbound_queue q
     WHERE q.status = 'leased' AND q.lease_expires_at <= v_now
     ORDER BY q.created_at ASC
     FOR UPDATE SKIP LOCKED
  LOOP
    SELECT * INTO v_attempt
      FROM private_integrations.instadm_send_attempts sa
     WHERE sa.job_id = v_row.id
     ORDER BY sa.reserved_at DESC, sa.attempt_number DESC
     LIMIT 1
     FOR UPDATE;

    -- Case A: External request may have been initiated or accepted -> NEVER requeue blindly!
    IF FOUND AND v_attempt.status IN ('dispatching', 'provider_accepted', 'reconciled_accepted', 'outcome_unknown') THEN
      IF v_attempt.status = 'dispatching' THEN
        UPDATE private_integrations.instadm_send_attempts
           SET status = 'outcome_unknown',
               provider_outcome = 'outcome_unknown',
               sanitized_summary = 'Worker lease expired during active external dispatch.',
               completed_at = v_now
         WHERE id = v_attempt.id;

        UPDATE public.instadm_delivery_actions
           SET action_state = 'OUTCOME_UNKNOWN', outcome = 'outcome_unknown', outcome_unknown_at = v_now
         WHERE id = v_attempt.action_id;
      END IF;

      UPDATE private_integrations.instadm_outbound_queue
         SET status = 'outcome_unknown', lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
             last_error_code = 'LEASE_EXPIRED_DURING_DISPATCH',
             last_error_message = 'Worker lease expired after dispatch started; requires reconciliation.',
             outcome_unknown_at = COALESCE(outcome_unknown_at, v_now),
             updated_at = v_now
       WHERE id = v_row.id;

      IF v_row.job_kind = 'public_reply' THEN
        UPDATE public.instadm_deliveries
           SET public_reply_error = COALESCE(public_reply_error, 'Public reply lease expired during dispatch; requires reconciliation.'),
               updated_at = v_now
         WHERE id = v_row.delivery_id;
      ELSE
        UPDATE public.instadm_deliveries
           SET status = 'OUTCOME_UNKNOWN',
               last_error_code = 'LEASE_EXPIRED_DURING_DISPATCH',
               last_error_message = 'Worker lease expired after dispatch started; requires reconciliation.',
               updated_at = v_now
         WHERE id = v_row.delivery_id AND status NOT IN ('SENT', 'CANCELED', 'FAILED');
      END IF;

      v_out_unknown := v_out_unknown + 1;
      CONTINUE;
    END IF;

    -- Case B: Zero external request started (NULL / 'reserved' / 'canceled' / 'definitive_failure')
    IF FOUND AND v_attempt.status = 'reserved' THEN
      UPDATE private_integrations.instadm_send_attempts
         SET status = 'canceled', provider_outcome = 'pre_send_aborted', completed_at = v_now,
             sanitized_summary = 'Reservation expired cleanly before HTTP request initiated.'
       WHERE id = v_attempt.id;

      UPDATE public.instadm_delivery_actions
         SET action_state = CASE WHEN v_row.attempt_count >= v_row.max_attempts THEN 'DEAD_LETTERED' ELSE 'READY' END
       WHERE id = v_attempt.action_id AND action_state = 'RESERVED';

      IF v_attempt.rate_slot_id IS NOT NULL THEN
        PERFORM public.instadm_release_account_rate_slot_v2(v_attempt.rate_slot_id, NULL, v_attempt.id, TRUE);
      END IF;
    END IF;

    IF v_row.attempt_count >= v_row.max_attempts THEN
      UPDATE private_integrations.instadm_outbound_queue
         SET status = 'dead_letter', lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
             dead_lettered_at = v_now,
             last_error_code = COALESCE(last_error_code, 'LEASE_EXPIRED_MAX_ATTEMPTS'),
             last_error_message = COALESCE(last_error_message, 'Outbound worker lease expired before dispatch at max attempts.'),
             updated_at = v_now
       WHERE id = v_row.id;

      IF v_row.action_id IS NOT NULL THEN
        UPDATE public.instadm_delivery_actions
           SET action_state = 'DEAD_LETTERED',
               dead_lettered_at = COALESCE(dead_lettered_at, v_now),
               completed_at = COALESCE(completed_at, v_now)
         WHERE id = v_row.action_id
           AND action_state IN ('READY', 'RESERVED', 'DEFERRED', 'RETRY_SCHEDULED');
      END IF;

      SELECT * INTO v_deliv FROM public.instadm_deliveries WHERE id = v_row.delivery_id FOR UPDATE;
      IF FOUND AND v_row.job_kind <> 'public_reply' AND v_deliv.status IN ('PLANNED', 'QUEUED', 'PROCESSING') THEN
        UPDATE public.instadm_deliveries
           SET status = 'FAILED', stage = 'COMPLETED', failed_at = COALESCE(failed_at, v_now),
               last_error_code = COALESCE(last_error_code, 'LEASE_EXPIRED_MAX_ATTEMPTS'),
               updated_at = v_now
         WHERE id = v_deliv.id;

        IF v_deliv.rule_id IS NOT NULL AND v_deliv.contact_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM public.instadm_delivery_actions da WHERE da.delivery_id = v_deliv.id AND da.action_state IN ('PROVIDER_ACCEPTED', 'OUTCOME_UNKNOWN')) THEN
          DELETE FROM public.instadm_once_per_contact
           WHERE rule_id = v_deliv.rule_id AND contact_id = v_deliv.contact_id AND delivery_id = v_deliv.id;
        END IF;
      ELSIF FOUND AND v_row.job_kind = 'public_reply' THEN
        UPDATE public.instadm_deliveries
           SET public_reply_error = COALESCE(public_reply_error, 'Public reply lease expired at maximum attempts.'),
               updated_at = v_now
         WHERE id = v_deliv.id;
      END IF;
      v_out_dead := v_out_dead + 1;
    ELSE
      UPDATE private_integrations.instadm_outbound_queue
         SET status = 'delayed', available_at = v_now + INTERVAL '5 seconds',
             lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
             last_error_code = COALESCE(last_error_code, 'LEASE_EXPIRED_RECLAIMED'),
             updated_at = v_now
       WHERE id = v_row.id;

      IF v_row.job_kind <> 'public_reply' THEN
        UPDATE public.instadm_deliveries
           SET status = CASE WHEN status = 'PROCESSING' THEN 'QUEUED' ELSE status END, updated_at = v_now
         WHERE id = v_row.delivery_id;
      END IF;

      v_out_retry := v_out_retry + 1;
    END IF;
  END LOOP;

  UPDATE private_integrations.instadm_worker_leases
     SET status = 'stopped'
   WHERE status = 'active' AND lease_expires_at <= v_now;

  RETURN jsonb_build_object(
    'ok', true,
    'reclaimed_inbound', (v_in_res->>'in_dead')::integer + (v_in_res->>'in_retry')::integer,
    'requeued_inbound', (v_in_res->>'in_retry')::integer,
    'dead_lettered_inbound', (v_in_res->>'in_dead')::integer,
    'reclaimed_outbound', v_out_unknown + v_out_dead + v_out_retry,
    'unknown_isolated_outbound', v_out_unknown,
    'requeued_outbound', v_out_retry,
    'dead_lettered_outbound', v_out_dead
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_reclaim_expired_leases_v3() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_reclaim_expired_leases_v3() TO service_role;

-- 7.10 Audited Operator Reconciliation, Dead-Letter Replay & Unsent Action Cancellation
CREATE OR REPLACE FUNCTION public.instadm_operator_reconcile_attempt(
  p_attempt_id UUID,
  p_actor_user_id UUID,
  p_actor_surface TEXT,
  p_resolution TEXT,
  p_evidence_type TEXT,
  p_evidence_ref TEXT DEFAULT NULL,
  p_reason TEXT DEFAULT 'Operator reconciliation'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_attempt private_integrations.instadm_send_attempts%ROWTYPE;
  v_deliv public.instadm_deliveries%ROWTYPE;
  v_action public.instadm_delivery_actions%ROWTYPE;
  v_prev_deliv TEXT;
  v_prev_action TEXT;
  v_prev_attempt TEXT;
  v_new_deliv TEXT;
  v_new_action TEXT;
  v_new_attempt TEXT;
  v_pub_action public.instadm_delivery_actions%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_actor_user_id IS NULL OR p_actor_surface NOT IN ('admin_console', 'workspace_api', 'system_reconcile') THEN
    RAISE EXCEPTION 'Authorized operator and surface are required.' USING ERRCODE = '22023';
  END IF;

  IF p_resolution NOT IN ('reconcile_accepted', 'reconcile_unsent') THEN
    RAISE EXCEPTION 'Invalid p_resolution: %', p_resolution USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_attempt FROM private_integrations.instadm_send_attempts WHERE id = p_attempt_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;

  IF v_attempt.status <> 'outcome_unknown' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ATTEMPT_NOT_OUTCOME_UNKNOWN', 'status', v_attempt.status);
  END IF;

  IF p_resolution = 'reconcile_accepted' AND (p_evidence_ref IS NULL OR pg_catalog.btrim(p_evidence_ref) = '') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'AUTHORITATIVE_EVIDENCE_REQUIRED', 'message', 'Accepting an unknown outcome requires authoritative provider evidence.');
  END IF;

  SELECT * INTO v_deliv FROM public.instadm_deliveries WHERE id = v_attempt.delivery_id FOR UPDATE;
  SELECT * INTO v_action FROM public.instadm_delivery_actions WHERE id = v_attempt.action_id FOR UPDATE;

  v_prev_deliv := v_deliv.status;
  v_prev_action := v_action.action_state;
  v_prev_attempt := v_attempt.status;

  IF p_resolution = 'reconcile_accepted' THEN
    v_new_attempt := 'reconciled_accepted';
    v_new_action := 'PROVIDER_ACCEPTED';
    v_new_deliv := CASE
      WHEN v_action.action_kind IN ('opening_dm', 'follow_gate_dm') THEN 'AWAITING_RESPONSE'
      ELSE 'SENT'
    END;

    UPDATE private_integrations.instadm_send_attempts
       SET status = v_new_attempt,
           provider_outcome = 'confirmed_acceptance',
           provider_message_id = COALESCE(NULLIF(pg_catalog.btrim(p_evidence_ref), ''), provider_message_id),
           reconciled_at = v_now,
           reconciled_by = p_actor_user_id,
           reconciled_reason = pg_catalog.left(p_reason, 400)
     WHERE id = v_attempt.id;

    UPDATE public.instadm_delivery_actions
       SET action_state = v_new_action,
           outcome = 'accepted',
           provider_message_id = COALESCE(NULLIF(pg_catalog.btrim(p_evidence_ref), ''), provider_message_id),
           provider_accepted_at = v_now,
           completed_at = v_now
     WHERE id = v_action.id;

    IF v_action.action_kind <> 'public_reply' THEN
      UPDATE public.instadm_deliveries
         SET status = v_new_deliv,
             stage = CASE v_action.action_kind WHEN 'opening_dm' THEN 'AWAITING_OPENING' WHEN 'follow_gate_dm' THEN 'AWAITING_FOLLOW' ELSE 'COMPLETED' END,
             delivery_confirmation = 'provider_accepted_not_read_receipt',
             sent_at = CASE WHEN v_new_deliv = 'SENT' THEN COALESCE(sent_at, v_now) ELSE sent_at END,
             reconciled_at = v_now,
             reconciled_by = p_actor_user_id,
             last_error_code = NULL,
             last_error_message = NULL,
             updated_at = v_now
       WHERE id = v_deliv.id;

      -- Unblock any independent public_reply blocked on this accepted initial action
      SELECT * INTO v_pub_action
        FROM public.instadm_delivery_actions da
       WHERE da.delivery_id = v_deliv.id
         AND da.action_kind = 'public_reply'
         AND da.depends_on_action_id = v_action.id
         AND da.action_state = 'BLOCKED'
       LIMIT 1
       FOR UPDATE;

      IF FOUND THEN
        UPDATE public.instadm_delivery_actions
           SET action_state = 'READY'
         WHERE id = v_pub_action.id;

        INSERT INTO private_integrations.instadm_outbound_queue (
          delivery_id, action_id, workspace_id, connection_id, idempotency_key,
          job_kind, job_context, status, available_at, created_at, updated_at
        ) VALUES (
          v_deliv.id, v_pub_action.id, v_deliv.workspace_id, v_deliv.connection_id,
          'action:' || v_pub_action.id::text,
          'public_reply', jsonb_build_object('action_id', v_pub_action.id),
          'ready', v_now, v_now, v_now
        )
        ON CONFLICT (idempotency_key) DO NOTHING;
      END IF;
    ELSE
      v_new_deliv := v_deliv.status;
      UPDATE public.instadm_deliveries
         SET public_reply_sent_at = COALESCE(public_reply_sent_at, v_now),
             public_reply_error = NULL,
             reconciled_at = v_now,
             reconciled_by = p_actor_user_id,
             updated_at = v_now
       WHERE id = v_deliv.id;
    END IF;
  ELSE
    v_new_attempt := 'reconciled_unsent';
    v_new_action := 'FAILED_PERMANENTLY';
    v_new_deliv := CASE WHEN v_action.action_kind = 'public_reply' THEN v_deliv.status ELSE 'FAILED' END;

    UPDATE private_integrations.instadm_send_attempts
       SET status = v_new_attempt,
           provider_outcome = 'definitive_rejection',
           reconciled_at = v_now,
           reconciled_by = p_actor_user_id,
           reconciled_reason = pg_catalog.left(p_reason, 400)
     WHERE id = v_attempt.id;

    UPDATE public.instadm_delivery_actions
       SET action_state = v_new_action,
           outcome = 'permanent_error',
           definitive_failure_at = v_now,
           completed_at = v_now
     WHERE id = v_action.id;

    IF v_action.action_kind <> 'public_reply' THEN
      UPDATE public.instadm_deliveries
         SET status = 'FAILED',
             stage = 'COMPLETED',
             failed_at = COALESCE(failed_at, v_now),
             reconciled_at = v_now,
             reconciled_by = p_actor_user_id,
             updated_at = v_now
       WHERE id = v_deliv.id;

      -- Cancel any blocked downstream actions cleanly
      UPDATE public.instadm_delivery_actions
         SET action_state = 'CANCELED',
             canceled_at = v_now,
             completed_at = v_now
       WHERE delivery_id = v_deliv.id
         AND action_state = 'BLOCKED';

      -- Release once_per_contact only when no other action succeeded or remains unknown
      IF v_deliv.rule_id IS NOT NULL AND v_deliv.contact_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM public.instadm_delivery_actions da2
            WHERE da2.delivery_id = v_deliv.id
              AND da2.id <> v_action.id
              AND da2.action_state IN ('PROVIDER_ACCEPTED', 'OUTCOME_UNKNOWN')
         ) THEN
        DELETE FROM public.instadm_once_per_contact
         WHERE rule_id = v_deliv.rule_id
           AND contact_id = v_deliv.contact_id
           AND delivery_id = v_deliv.id;
      END IF;
    END IF;
  END IF;

  IF v_attempt.job_id IS NOT NULL THEN
    UPDATE private_integrations.instadm_outbound_queue
       SET status = 'completed', completed_at = v_now, updated_at = v_now
     WHERE id = v_attempt.job_id AND status = 'outcome_unknown';
  END IF;

  INSERT INTO private_integrations.instadm_operator_recovery_audit (
    workspace_id, delivery_id, action_id, attempt_id, actor_user_id, actor_surface,
    operation, previous_delivery_state, new_delivery_state,
    previous_action_state, new_action_state, previous_attempt_state, new_attempt_state,
    evidence_type, evidence_ref, reason, created_at
  ) VALUES (
    v_deliv.workspace_id, v_deliv.id, v_action.id, v_attempt.id, p_actor_user_id, p_actor_surface,
    p_resolution, v_prev_deliv, v_new_deliv,
    v_prev_action, v_new_action, v_prev_attempt, v_new_attempt,
    p_evidence_type, p_evidence_ref, pg_catalog.left(p_reason, 400), v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'resolution', p_resolution,
    'delivery_status', v_new_deliv,
    'action_state', v_new_action,
    'attempt_status', v_new_attempt
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_operator_reconcile_attempt(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_operator_reconcile_attempt(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_replay_unsent_dead_letter_action(
  p_job_id UUID,
  p_actor_user_id UUID,
  p_actor_surface TEXT,
  p_reason TEXT DEFAULT 'Eligible unsent dead-letter replay'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_job private_integrations.instadm_outbound_queue%ROWTYPE;
  v_deliv public.instadm_deliveries%ROWTYPE;
  v_action public.instadm_delivery_actions%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_actor_user_id IS NULL OR p_actor_surface NOT IN ('admin_console', 'workspace_api', 'system_reconcile') THEN
    RAISE EXCEPTION 'Authorized operator and surface are required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_job FROM private_integrations.instadm_outbound_queue WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;

  IF v_job.status = 'outcome_unknown' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'OUTCOME_UNKNOWN_REPLAY_FORBIDDEN');
  END IF;

  IF v_job.status <> 'dead_letter' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JOB_NOT_DEAD_LETTER', 'status', v_job.status);
  END IF;

  SELECT * INTO v_deliv FROM public.instadm_deliveries WHERE id = v_job.delivery_id FOR UPDATE;

  IF v_job.action_id IS NOT NULL THEN
    SELECT * INTO v_action FROM public.instadm_delivery_actions WHERE id = v_job.action_id FOR UPDATE;
  END IF;

  -- Strictly forbid replaying if any attempt was accepted or is uncertain
  IF EXISTS (
    SELECT 1 FROM private_integrations.instadm_send_attempts sa
     WHERE (
         (v_job.action_id IS NOT NULL AND sa.action_id = v_job.action_id)
         OR (v_job.action_id IS NULL AND sa.delivery_id = v_job.delivery_id)
       )
       AND sa.status IN ('dispatching', 'provider_accepted', 'reconciled_accepted', 'outcome_unknown')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_DEFINITIVELY_UNSENT');
  END IF;

  UPDATE private_integrations.instadm_outbound_queue
     SET status = 'ready',
         attempt_count = 0,
         available_at = v_now,
         lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
         dead_lettered_at = NULL,
         updated_at = v_now
   WHERE id = v_job.id;

  IF v_action.id IS NOT NULL THEN
    UPDATE public.instadm_delivery_actions
       SET action_state = 'READY', dead_lettered_at = NULL, completed_at = NULL
     WHERE id = v_action.id;
  END IF;

  IF v_action.id IS NULL OR v_action.action_kind IS DISTINCT FROM 'public_reply' THEN
    UPDATE public.instadm_deliveries
       SET status = CASE WHEN v_deliv.status = 'AWAITING_RESPONSE' THEN 'AWAITING_RESPONSE' ELSE 'QUEUED' END,
           updated_at = v_now
     WHERE id = v_deliv.id;
  END IF;

  INSERT INTO private_integrations.instadm_operator_recovery_audit (
    workspace_id, delivery_id, action_id, actor_user_id, actor_surface,
    operation, previous_delivery_state, new_delivery_state,
    previous_action_state, new_action_state, reason, created_at
  ) VALUES (
    v_deliv.workspace_id, v_deliv.id, v_action.id, p_actor_user_id, p_actor_surface,
    'replay_dead_letter', v_deliv.status,
    CASE
      WHEN v_action.id IS NOT NULL AND v_action.action_kind = 'public_reply' THEN v_deliv.status
      WHEN v_deliv.status = 'AWAITING_RESPONSE' THEN 'AWAITING_RESPONSE'
      ELSE 'QUEUED'
    END,
    v_action.action_state, CASE WHEN v_action.id IS NOT NULL THEN 'READY' ELSE NULL END,
    pg_catalog.left(p_reason, 400), v_now
  );

  RETURN jsonb_build_object('ok', true, 'job_id', v_job.id, 'action_id', v_action.id);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_replay_unsent_dead_letter_action(UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_replay_unsent_dead_letter_action(UUID, UUID, TEXT, TEXT) TO service_role;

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
  v_ext INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 10), 600);
  v_new_exp TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_ext::double precision);
  v_renewed_id UUID;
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
     AND lease_owner IS NOT DISTINCT FROM p_worker_id
     AND lease_token IS NOT DISTINCT FROM p_lease_token
     AND fence_token IS NOT DISTINCT FROM p_fence_token
  RETURNING id INTO v_renewed_id;

  IF v_renewed_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'renewed', false, 'code', 'LEASE_FENCE_LOST');
  END IF;

  PERFORM public.instadm_worker_heartbeat(p_worker_id, 'outbound', GREATEST(v_ext, 90), NULL);

  RETURN jsonb_build_object('ok', true, 'renewed', true, 'lease_expires_at', v_new_exp);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_renew_outbound_lease(UUID, TEXT, UUID, BIGINT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_renew_outbound_lease(UUID, TEXT, UUID, BIGINT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_enqueue_independent_action_job(
  p_delivery_id UUID,
  p_action_id UUID,
  p_job_kind TEXT DEFAULT 'action_step',
  p_available_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_sched TIMESTAMPTZ := COALESCE(p_available_at, v_now);
  v_action public.instadm_delivery_actions%ROWTYPE;
  v_deliv public.instadm_deliveries%ROWTYPE;
  v_dep_state TEXT;
  v_job_id UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_job_kind NOT IN ('action_step', 'public_reply') THEN
    RAISE EXCEPTION 'Invalid p_job_kind: %', p_job_kind USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_deliv FROM public.instadm_deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'enqueued', false, 'code', 'DELIVERY_NOT_FOUND');
  END IF;

  SELECT * INTO v_action
    FROM public.instadm_delivery_actions
   WHERE id = p_action_id
     AND delivery_id = p_delivery_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'enqueued', false, 'code', 'ACTION_NOT_FOUND');
  END IF;

  IF v_action.action_state NOT IN ('BLOCKED', 'READY', 'DEFERRED') THEN
    RETURN jsonb_build_object('ok', false, 'enqueued', false, 'code', 'ACTION_NOT_ELIGIBLE', 'action_state', v_action.action_state);
  END IF;

  IF v_action.depends_on_action_id IS NOT NULL THEN
    SELECT da.action_state INTO v_dep_state
      FROM public.instadm_delivery_actions da
     WHERE da.id = v_action.depends_on_action_id;
    IF v_dep_state IS DISTINCT FROM 'PROVIDER_ACCEPTED' THEN
      RETURN jsonb_build_object('ok', false, 'enqueued', false, 'code', 'DEPENDENCY_NOT_SATISFIED');
    END IF;
  END IF;

  IF v_action.action_state = 'BLOCKED' THEN
    UPDATE public.instadm_delivery_actions
       SET action_state = 'READY'
     WHERE id = v_action.id;
  END IF;

  INSERT INTO private_integrations.instadm_outbound_queue (
    delivery_id, action_id, workspace_id, connection_id, idempotency_key,
    job_kind, job_context, status, available_at, created_at, updated_at
  ) VALUES (
    v_deliv.id, v_action.id, v_deliv.workspace_id, v_deliv.connection_id,
    'action:' || v_action.id::text,
    p_job_kind, jsonb_build_object('action_id', v_action.id),
    'ready', v_sched, v_now, v_now
  )
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id INTO v_job_id;

  RETURN jsonb_build_object('ok', true, 'enqueued', v_job_id IS NOT NULL, 'duplicate', v_job_id IS NULL, 'job_id', v_job_id);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_enqueue_independent_action_job(UUID, UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_enqueue_independent_action_job(UUID, UUID, TEXT, TIMESTAMPTZ) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_cancel_unsent_action(
  p_action_id UUID,
  p_actor_user_id UUID,
  p_actor_surface TEXT,
  p_reason TEXT DEFAULT 'Operator canceled unsent action'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_action public.instadm_delivery_actions%ROWTYPE;
  v_deliv public.instadm_deliveries%ROWTYPE;
  v_prev_action TEXT;
  v_prev_deliv TEXT;
  v_new_deliv TEXT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_actor_user_id IS NULL OR p_actor_surface NOT IN ('admin_console', 'workspace_api', 'system_reconcile') THEN
    RAISE EXCEPTION 'Authorized operator and surface are required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_action FROM public.instadm_delivery_actions WHERE id = p_action_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;

  SELECT * INTO v_deliv FROM public.instadm_deliveries WHERE id = v_action.delivery_id FOR UPDATE;

  IF v_action.action_state IN ('DISPATCHING', 'PROVIDER_ACCEPTED', 'OUTCOME_UNKNOWN', 'CANCELED') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ACTION_CANNOT_BE_CANCELED', 'action_state', v_action.action_state);
  END IF;

  IF EXISTS (
    SELECT 1 FROM private_integrations.instadm_send_attempts sa
     WHERE sa.action_id = v_action.id
       AND sa.status IN ('reserved', 'dispatching', 'provider_accepted', 'reconciled_accepted', 'outcome_unknown')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ACTIVE_OR_ACCEPTED_ATTEMPT_EXISTS');
  END IF;

  v_prev_action := v_action.action_state;
  v_prev_deliv := v_deliv.status;
  v_new_deliv := v_deliv.status;

  UPDATE public.instadm_delivery_actions
     SET action_state = 'CANCELED',
         canceled_at = v_now,
         completed_at = COALESCE(completed_at, v_now)
   WHERE id = v_action.id;

  UPDATE private_integrations.instadm_outbound_queue
     SET status = 'completed',
         completed_at = v_now,
         last_error_code = 'CANCELED_BY_OPERATOR',
         last_error_message = pg_catalog.left(p_reason, 400),
         updated_at = v_now
   WHERE action_id = v_action.id
     AND status IN ('ready', 'delayed', 'dead_letter');

  IF v_action.action_kind <> 'public_reply' AND v_deliv.status IN ('PLANNED', 'QUEUED') THEN
    v_new_deliv := 'CANCELED';
    UPDATE public.instadm_deliveries
       SET status = 'CANCELED',
           stage = 'COMPLETED',
           reconciled_at = v_now,
           reconciled_by = p_actor_user_id,
           updated_at = v_now
     WHERE id = v_deliv.id;

    UPDATE public.instadm_delivery_actions
       SET action_state = 'CANCELED',
           canceled_at = v_now,
           completed_at = COALESCE(completed_at, v_now)
     WHERE delivery_id = v_deliv.id
       AND action_state = 'BLOCKED';

    IF v_deliv.rule_id IS NOT NULL AND v_deliv.contact_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.instadm_delivery_actions da
          WHERE da.delivery_id = v_deliv.id
            AND da.action_state IN ('PROVIDER_ACCEPTED', 'OUTCOME_UNKNOWN')
       ) THEN
      DELETE FROM public.instadm_once_per_contact
       WHERE rule_id = v_deliv.rule_id
         AND contact_id = v_deliv.contact_id
         AND delivery_id = v_deliv.id;
    END IF;
  END IF;

  INSERT INTO private_integrations.instadm_operator_recovery_audit (
    workspace_id, delivery_id, action_id, actor_user_id, actor_surface,
    operation, previous_delivery_state, new_delivery_state,
    previous_action_state, new_action_state, reason, created_at
  ) VALUES (
    v_deliv.workspace_id, v_deliv.id, v_action.id, p_actor_user_id, p_actor_surface,
    'cancel_action', v_prev_deliv, v_new_deliv,
    v_prev_action, 'CANCELED', pg_catalog.left(p_reason, 400), v_now
  );

  RETURN jsonb_build_object('ok', true, 'action_id', v_action.id, 'delivery_status', v_new_deliv);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_cancel_unsent_action(UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_cancel_unsent_action(UUID, UUID, TEXT, TEXT) TO service_role;

-- 7.11 Worker Graceful Shutdown & Enqueue Independent Action Job & Diagnostics RPCs
CREATE OR REPLACE FUNCTION public.instadm_stop_worker_lease(
  p_worker_id TEXT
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

  UPDATE private_integrations.instadm_worker_leases
     SET status = 'stopped',
         last_heartbeat_at = v_now,
         lease_expires_at = v_now
   WHERE worker_id = p_worker_id;

  RETURN jsonb_build_object('ok', true, 'worker_id', p_worker_id, 'status', 'stopped');
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_stop_worker_lease(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_stop_worker_lease(TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_get_send_attempts_for_delivery(
  p_workspace_id UUID,
  p_delivery_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_attempts JSONB;
  v_audit JSONB;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(jsonb_build_object(
    'id', sa.id,
    'delivery_id', sa.delivery_id,
    'action_id', sa.action_id,
    'attempt_number', sa.attempt_number,
    'action_kind', sa.action_kind,
    'provider_mode', sa.provider_mode,
    'status', sa.status,
    'provider_outcome', sa.provider_outcome,
    'http_status', sa.http_status,
    'provider_message_id', sa.provider_message_id,
    'provider_error_code', sa.provider_error_code,
    'sanitized_summary', sa.sanitized_summary,
    'reserved_at', sa.reserved_at,
    'dispatching_at', sa.dispatching_at,
    'completed_at', sa.completed_at,
    'reconciled_at', sa.reconciled_at,
    'reconciled_reason', sa.reconciled_reason
  ) ORDER BY sa.reserved_at ASC), '[]'::jsonb)
    INTO v_attempts
    FROM private_integrations.instadm_send_attempts sa
   WHERE sa.workspace_id = p_workspace_id
     AND sa.delivery_id = p_delivery_id;

  SELECT COALESCE(pg_catalog.jsonb_agg(jsonb_build_object(
    'id', ra.id,
    'operation', ra.operation,
    'previous_delivery_state', ra.previous_delivery_state,
    'new_delivery_state', ra.new_delivery_state,
    'previous_action_state', ra.previous_action_state,
    'new_action_state', ra.new_action_state,
    'evidence_type', ra.evidence_type,
    'reason', ra.reason,
    'created_at', ra.created_at
  ) ORDER BY ra.created_at DESC), '[]'::jsonb)
    INTO v_audit
    FROM private_integrations.instadm_operator_recovery_audit ra
   WHERE ra.workspace_id = p_workspace_id
     AND ra.delivery_id = p_delivery_id;

  RETURN jsonb_build_object('ok', true, 'attempts', v_attempts, 'recovery_audit', v_audit);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_send_attempts_for_delivery(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_send_attempts_for_delivery(UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_get_outbound_diagnostics(
  p_workspace_id UUID DEFAULT NULL,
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
  v_q RECORD;
  v_att RECORD;
  v_w RECORD;
  v_clicks RECORD;
  v_oldest_age_secs DOUBLE PRECISION;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'ready'), 0)::INTEGER AS ready_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'delayed'), 0)::INTEGER AS delayed_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'leased'), 0)::INTEGER AS leased_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'dead_letter'), 0)::INTEGER AS dead_letter_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE q.status = 'outcome_unknown'), 0)::INTEGER AS outcome_unknown_count,
    MIN(q.created_at) FILTER (WHERE q.status IN ('ready', 'delayed', 'leased')) AS oldest_queued_at
    INTO v_q
    FROM private_integrations.instadm_outbound_queue q
    JOIN public.instagram_connections ic ON ic.id = q.connection_id
   WHERE (p_workspace_id IS NULL OR q.workspace_id = p_workspace_id)
     AND (v_mode IS NULL OR ic.provider_mode = v_mode);

  v_oldest_age_secs := CASE
    WHEN v_q.oldest_queued_at IS NOT NULL THEN GREATEST(0, EXTRACT(EPOCH FROM (v_now - v_q.oldest_queued_at)))
    ELSE NULL
  END;

  SELECT
    COALESCE(pg_catalog.count(*) FILTER (WHERE sa.status IN ('provider_accepted', 'reconciled_accepted')), 0)::INTEGER AS accepted_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE sa.status = 'definitive_failure'), 0)::INTEGER AS definitive_failure_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE sa.status = 'outcome_unknown'), 0)::INTEGER AS unknown_outcome_count,
    COALESCE(pg_catalog.count(*) FILTER (WHERE sa.provider_outcome = 'rate_limited'), 0)::INTEGER AS rate_limited_count
    INTO v_att
    FROM private_integrations.instadm_send_attempts sa
   WHERE (p_workspace_id IS NULL OR sa.workspace_id = p_workspace_id)
     AND (v_mode IS NULL OR sa.provider_mode = v_mode);

  SELECT
    COALESCE(pg_catalog.count(*) FILTER (WHERE wl.status = 'active' AND wl.lease_expires_at > v_now), 0)::INTEGER AS active_workers,
    COALESCE(pg_catalog.count(*) FILTER (WHERE wl.status = 'active' AND wl.lease_expires_at <= v_now), 0)::INTEGER AS stale_workers
    INTO v_w
    FROM private_integrations.instadm_worker_leases wl;

  SELECT
    COALESCE(pg_catalog.count(*), 0)::INTEGER AS total_clicks,
    COALESCE(pg_catalog.count(*) FILTER (WHERE c.is_bot_suspected IS FALSE), 0)::INTEGER AS filtered_clicks,
    COALESCE(pg_catalog.count(DISTINCT c.visitor_hash), 0)::INTEGER AS deduplicated_clicks
    INTO v_clicks
    FROM public.instadm_link_clicks c
    JOIN public.instadm_tracked_links tl ON tl.id = c.link_id
    JOIN public.automation_rules ar ON ar.id = tl.rule_id
    JOIN public.instagram_connections ic ON ic.id = ar.instagram_connection_id
   WHERE (p_workspace_id IS NULL OR c.workspace_id = p_workspace_id)
     AND (v_mode IS NULL OR ic.provider_mode = v_mode);

  RETURN jsonb_build_object(
    'observed_at', v_now,
    'ready', v_q.ready_count,
    'delayed', v_q.delayed_count,
    'leased', v_q.leased_count,
    'dead_letter', v_q.dead_letter_count,
    'outcome_unknown', v_q.outcome_unknown_count,
    'oldest_queued_seconds', v_oldest_age_secs,
    'active_workers', v_w.active_workers,
    'stale_workers', v_w.stale_workers,
    'provider_accepted', v_att.accepted_count,
    'definitive_failures', v_att.definitive_failure_count,
    'attempt_outcome_unknown', v_att.unknown_outcome_count,
    'rate_limit_deferrals', v_att.rate_limited_count,
    'clicks_total', v_clicks.total_clicks,
    'clicks_human_suspected', v_clicks.filtered_clicks,
    'clicks_deduplicated', v_clicks.deduplicated_clicks
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_outbound_diagnostics(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_outbound_diagnostics(UUID, TEXT) TO service_role;

-- Update admin queue health to include uncertain send attempts & stale workers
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
  v_unknown_attempts JSONB;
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
  ) INTO v_inbound FROM private_integrations.instadm_inbound_queue;

  SELECT jsonb_build_object(
    'ready', pg_catalog.count(*) FILTER (WHERE status = 'ready')::INTEGER,
    'delayed', pg_catalog.count(*) FILTER (WHERE status = 'delayed')::INTEGER,
    'leased', pg_catalog.count(*) FILTER (WHERE status = 'leased')::INTEGER,
    'completed', pg_catalog.count(*) FILTER (WHERE status = 'completed')::INTEGER,
    'dead_letter', pg_catalog.count(*) FILTER (WHERE status = 'dead_letter')::INTEGER,
    'outcome_unknown', pg_catalog.count(*) FILTER (WHERE status = 'outcome_unknown')::INTEGER,
    'expired_leases', pg_catalog.count(*) FILTER (WHERE status = 'leased' AND lease_expires_at <= v_now)::INTEGER
  ) INTO v_outbound FROM private_integrations.instadm_outbound_queue;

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
    'attempt_id', sa.id,
    'workspace_id', sa.workspace_id,
    'delivery_id', sa.delivery_id,
    'action_id', sa.action_id,
    'action_kind', sa.action_kind,
    'provider_mode', sa.provider_mode,
    'provider_error_code', sa.provider_error_code,
    'sanitized_summary', sa.sanitized_summary,
    'reserved_at', sa.reserved_at
  ) ORDER BY sa.reserved_at DESC), '[]'::JSONB)
  INTO v_unknown_attempts
  FROM private_integrations.instadm_send_attempts sa
  WHERE sa.status = 'outcome_unknown';

  SELECT COALESCE(pg_catalog.jsonb_agg(jsonb_build_object(
    'channel_type', ws.channel_type,
    'verified_at', ws.verified_at,
    'last_event_at', ws.last_event_at
  )), '[]'::JSONB)
  INTO v_webhook FROM public.instadm_webhook_status ws;

  RETURN jsonb_build_object(
    'observed_at', v_now,
    'inbound_queue', v_inbound,
    'outbound_queue', v_outbound,
    'active_workers', v_workers,
    'unknown_outcome_attempts', v_unknown_attempts,
    'webhook_status', v_webhook
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_queue_health(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_queue_health(UUID, TEXT) TO service_role;

COMMIT;
