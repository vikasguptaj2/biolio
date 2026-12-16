-- =============================================================================
-- BIOLIO INSTADM PHASE 2 — DATABASE SCHEMA, PRIVATE QUEUES & RLS HARDENING
-- File: supabase/migrations/20261216010000_instadm_schema_queues_and_rls.sql
--
-- Purpose & Scope:
--   1. Preserve all existing Biolio Bio, auth, admin, billing, and Cloudinary tables.
--   2. Add workspace locale & primary Bio workspace tracking for multi-workspace team safety.
--   3. Relax instagram_connections from 1-per-workspace to multi-account per workspace,
--      isolating (channel_type, provider_mode, ig_user_id) for live vs sandbox accounts.
--   4. Extend automation_rules and add immutable instadm_rule_versions, contacts,
--      once-per-contact constraints, tracked links, link clicks, inbound events,
--      deliveries, delivery actions, Buffer integrations, media cache, webhook status,
--      workspace invitations, and workspace-scoped audit logs.
--   5. Create dedicated private_integrations queue, lease-fencing, rolling 750/hr
--      rate-window, single-use OAuth nonce, and creator MFA tables + service_role RPCs.
--   6. Enforce RLS + least-privilege grants + covering B-tree FK indexes on every table
--      while keeping Instagram live automation disabled by default.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. WORKSPACE & PROFILE EXTENSIONS (Bio-Safe Multi-Workspace Support)
-- =============================================================================
ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS locale TEXT NOT NULL DEFAULT 'en',
  ADD COLUMN IF NOT EXISTS primary_bio_workspace_id UUID REFERENCES public.workspaces(id) ON DELETE SET NULL;

ALTER TABLE public.user_profiles
  DROP CONSTRAINT IF EXISTS user_profiles_locale_check,
  ADD CONSTRAINT user_profiles_locale_check CHECK (locale IN ('en', 'es'));

CREATE INDEX IF NOT EXISTS idx_fk_user_profiles_primary_bio_ws
  ON public.user_profiles (primary_bio_workspace_id)
  WHERE primary_bio_workspace_id IS NOT NULL;

ALTER TABLE public.workspaces
  ADD COLUMN IF NOT EXISTS workspace_kind TEXT NOT NULL DEFAULT 'personal';

ALTER TABLE public.workspaces
  DROP CONSTRAINT IF EXISTS workspaces_workspace_kind_check,
  ADD CONSTRAINT workspaces_workspace_kind_check CHECK (workspace_kind IN ('personal', 'team'));

-- Safely backfill primary_bio_workspace_id for existing Bio creators without touching multi-membership behavior
UPDATE public.user_profiles up
   SET primary_bio_workspace_id = sub.workspace_id
  FROM (
    SELECT DISTINCT ON (w.owner_id)
           w.owner_id,
           w.id AS workspace_id
      FROM public.workspaces w
      LEFT JOIN public.bio_profiles bp ON bp.workspace_id = w.id
     WHERE w.status <> 'closed_anonymized'
     ORDER BY w.owner_id, (bp.id IS NOT NULL) DESC, w.created_at ASC
  ) sub
 WHERE up.id = sub.owner_id
   AND up.primary_bio_workspace_id IS NULL;

-- =============================================================================
-- 2. MULTI-ACCOUNT INSTAGRAM CONNECTIONS (Live + Sandbox Isolation)
-- =============================================================================
DO $$
DECLARE
  v_conname TEXT;
BEGIN
  -- Dynamically drop single-column UNIQUE(workspace_id) and UNIQUE(ig_user_id) constraints
  -- regardless of auto-generated constraint name across clean or reconciled DBs.
  FOR v_conname IN
    SELECT c.conname
      FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.conrelid = 'public.instagram_connections'::regclass
       AND c.contype = 'u'
       AND pg_catalog.array_length(c.conkey, 1) = 1
       AND a.attname IN ('workspace_id', 'ig_user_id')
  LOOP
    EXECUTE pg_catalog.format('ALTER TABLE public.instagram_connections DROP CONSTRAINT IF EXISTS %I;', v_conname);
  END LOOP;
END;
$$;

ALTER TABLE public.instagram_connections
  ADD COLUMN IF NOT EXISTS channel_type TEXT NOT NULL DEFAULT 'instagram',
  ADD COLUMN IF NOT EXISTS provider_mode TEXT NOT NULL DEFAULT 'live',
  ADD COLUMN IF NOT EXISTS display_name TEXT,
  ADD COLUMN IF NOT EXISTS connected_by_user_id UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS disconnected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE public.instagram_connections
  DROP CONSTRAINT IF EXISTS instagram_connections_login_product_check,
  ADD CONSTRAINT instagram_connections_login_product_check
    CHECK (login_product IN ('instagram_login', 'facebook_login', 'sandbox'));

ALTER TABLE public.instagram_connections
  DROP CONSTRAINT IF EXISTS instagram_connections_channel_type_check,
  ADD CONSTRAINT instagram_connections_channel_type_check
    CHECK (channel_type IN ('instagram', 'tiktok'));

ALTER TABLE public.instagram_connections
  DROP CONSTRAINT IF EXISTS instagram_connections_provider_mode_check,
  ADD CONSTRAINT instagram_connections_provider_mode_check
    CHECK (provider_mode IN ('live', 'sandbox'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'public.instagram_connections'::regclass
       AND conname = 'uq_instagram_connections_channel_mode_ig_user'
  ) THEN
    ALTER TABLE public.instagram_connections
      ADD CONSTRAINT uq_instagram_connections_channel_mode_ig_user
      UNIQUE (channel_type, provider_mode, ig_user_id);
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_ig_connections_workspace_status
  ON public.instagram_connections (workspace_id, status, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_fk_ig_connections_connected_by
  ON public.instagram_connections (connected_by_user_id)
  WHERE connected_by_user_id IS NOT NULL;

-- =============================================================================
-- 3. AUTOMATION RULES EXTENSIONS & IMMUTABLE RULE VERSIONS
-- =============================================================================
ALTER TABLE public.automation_rules
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'DRAFT',
  ADD COLUMN IF NOT EXISTS trigger_type TEXT NOT NULL DEFAULT 'COMMENT',
  ADD COLUMN IF NOT EXISTS post_scope TEXT NOT NULL DEFAULT 'ANY',
  ADD COLUMN IF NOT EXISTS target_media_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS buffer_post_id TEXT,
  ADD COLUMN IF NOT EXISTS conversa_match_mode TEXT NOT NULL DEFAULT 'KEYWORDS',
  ADD COLUMN IF NOT EXISTS whole_word BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS once_per_contact BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS response_config JSONB NOT NULL DEFAULT '{}'::JSONB,
  ADD COLUMN IF NOT EXISTS armed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS scope_resolved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS current_version_id UUID;

ALTER TABLE public.automation_rules
  DROP CONSTRAINT IF EXISTS automation_rules_status_check,
  ADD CONSTRAINT automation_rules_status_check CHECK (status IN ('DRAFT', 'ACTIVE', 'PAUSED')),
  DROP CONSTRAINT IF EXISTS automation_rules_trigger_type_check,
  ADD CONSTRAINT automation_rules_trigger_type_check CHECK (trigger_type IN ('COMMENT', 'MESSAGE')),
  DROP CONSTRAINT IF EXISTS automation_rules_post_scope_check,
  ADD CONSTRAINT automation_rules_post_scope_check CHECK (post_scope IN ('ANY', 'SPECIFIC', 'NEXT_POST', 'BUFFER_POST')),
  DROP CONSTRAINT IF EXISTS automation_rules_conversa_match_mode_check,
  ADD CONSTRAINT automation_rules_conversa_match_mode_check CHECK (conversa_match_mode IN ('KEYWORDS', 'ANYTHING'));

CREATE INDEX IF NOT EXISTS idx_fk_automation_rules_created_by
  ON public.automation_rules (created_by)
  WHERE created_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_automation_rules_active_eval
  ON public.automation_rules (instagram_connection_id, status, trigger_type, post_scope)
  WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS public.instadm_rule_versions (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  rule_id UUID NOT NULL,
  workspace_id UUID NOT NULL,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('COMMENT', 'MESSAGE')),
  post_scope TEXT NOT NULL CHECK (post_scope IN ('ANY', 'SPECIFIC', 'NEXT_POST', 'BUFFER_POST')),
  media_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  buffer_post_id TEXT,
  match_mode TEXT NOT NULL CHECK (match_mode IN ('KEYWORDS', 'ANYTHING')),
  keywords TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  whole_word BOOLEAN NOT NULL DEFAULT TRUE,
  once_per_contact BOOLEAN NOT NULL DEFAULT TRUE,
  response_config JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_by UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (rule_id, version_number),
  UNIQUE (id, rule_id),
  UNIQUE (id, workspace_id),
  FOREIGN KEY (rule_id, workspace_id) REFERENCES public.automation_rules(id, workspace_id) ON DELETE CASCADE
);

ALTER TABLE public.automation_rules
  DROP CONSTRAINT IF EXISTS fk_automation_rules_current_version,
  ADD CONSTRAINT fk_automation_rules_current_version
    FOREIGN KEY (current_version_id, id)
    REFERENCES public.instadm_rule_versions(id, rule_id)
    DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX IF NOT EXISTS idx_fk_automation_rules_current_version
  ON public.automation_rules (current_version_id, id)
  WHERE current_version_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_instadm_rule_versions_ws_rule
  ON public.instadm_rule_versions (workspace_id, rule_id, version_number DESC);

CREATE INDEX IF NOT EXISTS idx_fk_instadm_rule_versions_created_by
  ON public.instadm_rule_versions (created_by)
  WHERE created_by IS NOT NULL;

CREATE OR REPLACE FUNCTION public.prevent_instadm_rule_version_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'instadm_rule_versions rows are immutable and cannot be updated.' USING ERRCODE = '42501';
  END IF;

  -- Allow parent ON DELETE CASCADE after parent automation_rules row has been removed;
  -- reject direct DELETE attempts while the owning rule still exists.
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM public.automation_rules ar WHERE ar.id = OLD.rule_id) THEN
      RAISE EXCEPTION 'instadm_rule_versions rows are immutable and cannot be deleted directly.' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_immutable_instadm_rule_versions ON public.instadm_rule_versions;
CREATE TRIGGER trg_immutable_instadm_rule_versions
  BEFORE UPDATE OR DELETE ON public.instadm_rule_versions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_instadm_rule_version_mutation();

-- =============================================================================
-- 4. CONTACTS, WORKSPACE INVITATIONS, INBOUND EVENTS, DELIVERIES & TRACKED LINKS
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.instadm_workspace_invitations (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  email CITEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('admin', 'editor')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  accepted_by UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_instadm_invitations_workspace_open
  ON public.instadm_workspace_invitations (workspace_id, created_at DESC)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_fk_instadm_invitations_invited_by
  ON public.instadm_workspace_invitations (invited_by)
  WHERE invited_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_fk_instadm_invitations_accepted_by
  ON public.instadm_workspace_invitations (accepted_by)
  WHERE accepted_by IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.instadm_contacts (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  connection_id UUID NOT NULL,
  external_user_id TEXT NOT NULL,
  username TEXT,
  display_name TEXT,
  avatar_url TEXT,
  is_follower BOOLEAN,
  follower_checked_at TIMESTAMPTZ,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_interaction_at TIMESTAMPTZ,
  last_interaction_type TEXT CHECK (last_interaction_type IS NULL OR last_interaction_type IN ('comment', 'message', 'story_reply', 'postback')),
  interaction_count INTEGER NOT NULL DEFAULT 0 CHECK (interaction_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (connection_id, external_user_id),
  UNIQUE (id, workspace_id),
  FOREIGN KEY (connection_id, workspace_id) REFERENCES public.instagram_connections(id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_instadm_contacts_ws_last_seen
  ON public.instadm_contacts (workspace_id, last_seen_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_instadm_contacts_conn_ws
  ON public.instadm_contacts (connection_id, workspace_id);

CREATE TABLE IF NOT EXISTS public.instadm_tracked_links (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  rule_id UUID NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0 AND position < 3),
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[A-Za-z0-9]{6,16}$'),
  label TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(label)) BETWEEN 1 AND 40),
  destination_url TEXT NOT NULL CHECK (destination_url ~* '^https?://' AND destination_url !~ '[[:cntrl:]]'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (rule_id, position),
  UNIQUE (id, workspace_id),
  FOREIGN KEY (rule_id, workspace_id) REFERENCES public.automation_rules(id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_instadm_tracked_links_ws_rule
  ON public.instadm_tracked_links (workspace_id, rule_id);

CREATE TABLE IF NOT EXISTS public.instadm_inbound_events (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID REFERENCES public.workspaces(id) ON DELETE SET NULL,
  connection_id UUID,
  channel_type TEXT NOT NULL DEFAULT 'instagram' CHECK (channel_type IN ('instagram', 'tiktok')),
  provider_mode TEXT NOT NULL DEFAULT 'live' CHECK (provider_mode IN ('live', 'sandbox')),
  event_kind TEXT NOT NULL CHECK (event_kind IN ('comment', 'message', 'story_reply', 'postback')),
  external_account_id TEXT NOT NULL,
  external_event_id TEXT NOT NULL,
  dedup_key TEXT NOT NULL UNIQUE,
  signature_verified BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'queued', 'processing', 'processed', 'ignored', 'failed')),
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  event_occurred_at TIMESTAMPTZ,
  retention_expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 days'),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  FOREIGN KEY (connection_id, workspace_id) REFERENCES public.instagram_connections(id, workspace_id) ON DELETE SET NULL (connection_id)
);

CREATE INDEX IF NOT EXISTS idx_instadm_inbound_events_ws_status
  ON public.instadm_inbound_events (workspace_id, status, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_instadm_inbound_events_conn
  ON public.instadm_inbound_events (connection_id, workspace_id)
  WHERE connection_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_instadm_inbound_events_retention
  ON public.instadm_inbound_events (retention_expires_at);

CREATE TABLE IF NOT EXISTS public.instadm_deliveries (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  connection_id UUID NOT NULL,
  rule_id UUID,
  rule_version_id UUID,
  inbound_event_id UUID REFERENCES public.instadm_inbound_events(id) ON DELETE SET NULL,
  contact_id UUID,
  contact_external_id TEXT NOT NULL,
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('comment', 'message', 'story_reply', 'postback')),
  external_event_id TEXT NOT NULL,
  dedup_key TEXT NOT NULL UNIQUE,
  stage TEXT NOT NULL DEFAULT 'PENDING' CHECK (stage IN ('PENDING', 'AWAITING_OPENING', 'AWAITING_FOLLOW', 'CONTENT_PENDING', 'COMPLETED')),
  status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'PROCESSING', 'AWAITING_RESPONSE', 'SENT', 'FAILED', 'OUTCOME_UNKNOWN', 'SKIPPED', 'CANCELED')),
  matched_keyword TEXT,
  rendered_payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  provider_message_id TEXT,
  last_error_code TEXT,
  last_error_message TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  scheduled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, workspace_id),
  FOREIGN KEY (connection_id, workspace_id) REFERENCES public.instagram_connections(id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (rule_id, workspace_id) REFERENCES public.automation_rules(id, workspace_id) ON DELETE SET NULL (rule_id),
  FOREIGN KEY (rule_version_id, workspace_id) REFERENCES public.instadm_rule_versions(id, workspace_id) ON DELETE SET NULL (rule_version_id),
  FOREIGN KEY (contact_id, workspace_id) REFERENCES public.instadm_contacts(id, workspace_id) ON DELETE SET NULL (contact_id)
);

CREATE INDEX IF NOT EXISTS idx_instadm_deliveries_ws_created
  ON public.instadm_deliveries (workspace_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_instadm_deliveries_rule_status
  ON public.instadm_deliveries (rule_id, status)
  WHERE rule_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_instadm_deliveries_conn_ws
  ON public.instadm_deliveries (connection_id, workspace_id);

CREATE INDEX IF NOT EXISTS idx_instadm_deliveries_rule_version_ws
  ON public.instadm_deliveries (rule_version_id, workspace_id)
  WHERE rule_version_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_instadm_deliveries_inbound_event
  ON public.instadm_deliveries (inbound_event_id)
  WHERE inbound_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_instadm_deliveries_contact_ws
  ON public.instadm_deliveries (contact_id, workspace_id)
  WHERE contact_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_instadm_deliveries_postback_lookup
  ON public.instadm_deliveries (connection_id, contact_external_id, status, updated_at DESC)
  WHERE status = 'AWAITING_RESPONSE';

CREATE TABLE IF NOT EXISTS public.instadm_delivery_actions (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  delivery_id UUID NOT NULL,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
  action_kind TEXT NOT NULL CHECK (action_kind IN ('opening_dm', 'follow_check', 'follow_gate_dm', 'content_dm', 'public_reply')),
  idempotency_key TEXT NOT NULL UNIQUE,
  http_status INTEGER,
  provider_message_id TEXT,
  provider_error_code TEXT,
  provider_error_subcode TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('in_flight', 'accepted', 'transient_error', 'permanent_error', 'outcome_unknown', 'rate_limited')),
  response_summary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  UNIQUE (delivery_id, action_kind, attempt_number),
  FOREIGN KEY (delivery_id, workspace_id) REFERENCES public.instadm_deliveries(id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_instadm_delivery_actions_delivery
  ON public.instadm_delivery_actions (delivery_id, workspace_id, attempt_number ASC);

CREATE INDEX IF NOT EXISTS idx_instadm_delivery_actions_ws_created
  ON public.instadm_delivery_actions (workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.instadm_once_per_contact (
  rule_id UUID NOT NULL,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL,
  delivery_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (rule_id, contact_id),
  FOREIGN KEY (rule_id, workspace_id) REFERENCES public.automation_rules(id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (contact_id, workspace_id) REFERENCES public.instadm_contacts(id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (delivery_id, workspace_id) REFERENCES public.instadm_deliveries(id, workspace_id) ON DELETE SET NULL (delivery_id)
);

CREATE INDEX IF NOT EXISTS idx_instadm_once_per_contact_ws_rule
  ON public.instadm_once_per_contact (workspace_id, rule_id);

CREATE INDEX IF NOT EXISTS idx_instadm_once_per_contact_contact_ws
  ON public.instadm_once_per_contact (contact_id, workspace_id);

CREATE INDEX IF NOT EXISTS idx_instadm_once_per_contact_delivery_ws
  ON public.instadm_once_per_contact (delivery_id, workspace_id)
  WHERE delivery_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.instadm_link_clicks (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  link_id UUID NOT NULL,
  delivery_id UUID,
  visitor_hash TEXT NOT NULL,
  clicked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (link_id, workspace_id) REFERENCES public.instadm_tracked_links(id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (delivery_id, workspace_id) REFERENCES public.instadm_deliveries(id, workspace_id) ON DELETE SET NULL (delivery_id)
);

CREATE INDEX IF NOT EXISTS idx_instadm_link_clicks_ws_link_time
  ON public.instadm_link_clicks (workspace_id, link_id, clicked_at DESC);

CREATE INDEX IF NOT EXISTS idx_instadm_link_clicks_link_ws
  ON public.instadm_link_clicks (link_id, workspace_id);

CREATE INDEX IF NOT EXISTS idx_instadm_link_clicks_delivery_ws
  ON public.instadm_link_clicks (delivery_id, workspace_id)
  WHERE delivery_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.instadm_buffer_integrations (
  workspace_id UUID PRIMARY KEY REFERENCES public.workspaces(id) ON DELETE CASCADE,
  organization_id TEXT,
  organization_name TEXT,
  connected_by UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  last_synced_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fk_instadm_buffer_connected_by
  ON public.instadm_buffer_integrations (connected_by)
  WHERE connected_by IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.instadm_media_cache (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  connection_id UUID NOT NULL,
  external_media_id TEXT NOT NULL,
  media_type TEXT NOT NULL DEFAULT 'IMAGE',
  media_url TEXT,
  thumbnail_url TEXT,
  permalink TEXT,
  caption TEXT,
  published_at TIMESTAMPTZ,
  cached_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (connection_id, external_media_id),
  FOREIGN KEY (connection_id, workspace_id) REFERENCES public.instagram_connections(id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_instadm_media_cache_ws_conn
  ON public.instadm_media_cache (workspace_id, connection_id, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_instadm_media_cache_conn_ws
  ON public.instadm_media_cache (connection_id, workspace_id);

CREATE TABLE IF NOT EXISTS public.instadm_webhook_status (
  channel_type TEXT PRIMARY KEY CHECK (channel_type IN ('instagram', 'tiktok')),
  verified_at TIMESTAMPTZ,
  last_event_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.instadm_audit_logs (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  ip_hmac TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_instadm_audit_logs_ws_created
  ON public.instadm_audit_logs (workspace_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_fk_instadm_audit_logs_actor
  ON public.instadm_audit_logs (actor_user_id)
  WHERE actor_user_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.prevent_instadm_audit_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'instadm_audit_logs is append-only and cannot be updated.' USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_immutable_instadm_audit_logs ON public.instadm_audit_logs;
CREATE TRIGGER trg_immutable_instadm_audit_logs
  BEFORE UPDATE ON public.instadm_audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_instadm_audit_update();

-- =============================================================================
-- 5. PRIVATE SCHEMA TABLES (OAuth Nonces, MFA, Buffer Secrets, Queues & Leases)
-- =============================================================================
CREATE TABLE IF NOT EXISTS private_integrations.oauth_nonces (
  nonce_hash TEXT PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  channel_type TEXT NOT NULL DEFAULT 'instagram' CHECK (channel_type IN ('instagram', 'tiktok')),
  login_product TEXT NOT NULL DEFAULT 'instagram_login' CHECK (login_product IN ('instagram_login', 'facebook_login', 'sandbox')),
  redirect_to TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_oauth_nonces_expires_at
  ON private_integrations.oauth_nonces (expires_at);

CREATE INDEX IF NOT EXISTS idx_oauth_nonces_workspace_id
  ON private_integrations.oauth_nonces (workspace_id);

CREATE INDEX IF NOT EXISTS idx_oauth_nonces_user_id
  ON private_integrations.oauth_nonces (user_id);

CREATE TABLE IF NOT EXISTS private_integrations.creator_security (
  user_id UUID PRIMARY KEY REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  encrypted_mfa_secret TEXT,
  recovery_code_hashes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  key_version INTEGER NOT NULL DEFAULT 1 CHECK (key_version >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS private_integrations.mfa_used_codes (
  user_id UUID NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, code_hash)
);

CREATE INDEX IF NOT EXISTS idx_mfa_used_codes_expires_at
  ON private_integrations.mfa_used_codes (expires_at);

CREATE TABLE IF NOT EXISTS private_integrations.buffer_credentials (
  workspace_id UUID PRIMARY KEY REFERENCES public.instadm_buffer_integrations(workspace_id) ON DELETE CASCADE,
  encrypted_api_key TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1 CHECK (key_version >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS private_integrations.instadm_worker_leases (
  worker_id TEXT PRIMARY KEY,
  queue_name TEXT NOT NULL CHECK (queue_name IN ('inbound', 'outbound', 'all')),
  fence_epoch BIGINT NOT NULL DEFAULT 1 CHECK (fence_epoch >= 1),
  hostname TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_expires_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'draining', 'stopped')),
  processed_count BIGINT NOT NULL DEFAULT 0 CHECK (processed_count >= 0)
);

CREATE INDEX IF NOT EXISTS idx_instadm_worker_leases_status_exp
  ON private_integrations.instadm_worker_leases (status, lease_expires_at DESC);

CREATE TABLE IF NOT EXISTS private_integrations.instadm_inbound_queue (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  inbound_event_id UUID NOT NULL UNIQUE REFERENCES public.instadm_inbound_events(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES public.workspaces(id) ON DELETE CASCADE,
  connection_id UUID REFERENCES public.instagram_connections(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'delayed', 'leased', 'completed', 'dead_letter', 'paused')),
  priority INTEGER NOT NULL DEFAULT 100,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_owner TEXT,
  lease_token UUID,
  fence_token BIGINT NOT NULL DEFAULT 0 CHECK (fence_token >= 0),
  lease_expires_at TIMESTAMPTZ,
  last_error_code TEXT,
  last_error_message TEXT,
  dead_lettered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_instadm_inbound_queue_poll
  ON private_integrations.instadm_inbound_queue (status, available_at ASC, priority ASC, created_at ASC)
  WHERE status IN ('ready', 'delayed', 'leased');

CREATE INDEX IF NOT EXISTS idx_instadm_inbound_queue_ws
  ON private_integrations.instadm_inbound_queue (workspace_id)
  WHERE workspace_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_instadm_inbound_queue_conn
  ON private_integrations.instadm_inbound_queue (connection_id)
  WHERE connection_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS private_integrations.instadm_outbound_queue (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  delivery_id UUID NOT NULL UNIQUE REFERENCES public.instadm_deliveries(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  connection_id UUID NOT NULL REFERENCES public.instagram_connections(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'delayed', 'leased', 'completed', 'dead_letter', 'outcome_unknown', 'paused')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_owner TEXT,
  lease_token UUID,
  fence_token BIGINT NOT NULL DEFAULT 0 CHECK (fence_token >= 0),
  lease_expires_at TIMESTAMPTZ,
  last_error_code TEXT,
  last_error_message TEXT,
  outcome_unknown_at TIMESTAMPTZ,
  dead_lettered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_instadm_outbound_queue_poll
  ON private_integrations.instadm_outbound_queue (status, available_at ASC, created_at ASC)
  WHERE status IN ('ready', 'delayed', 'leased');

CREATE INDEX IF NOT EXISTS idx_instadm_outbound_queue_ws
  ON private_integrations.instadm_outbound_queue (workspace_id);

CREATE INDEX IF NOT EXISTS idx_instadm_outbound_queue_conn_status
  ON private_integrations.instadm_outbound_queue (connection_id, status);

CREATE TABLE IF NOT EXISTS private_integrations.instadm_rate_windows (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  connection_id UUID NOT NULL REFERENCES public.instagram_connections(id) ON DELETE CASCADE,
  delivery_id UUID REFERENCES public.instadm_deliveries(id) ON DELETE SET NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  window_expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_instadm_rate_windows_conn_exp
  ON private_integrations.instadm_rate_windows (connection_id, window_expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_instadm_rate_windows_delivery
  ON private_integrations.instadm_rate_windows (delivery_id)
  WHERE delivery_id IS NOT NULL;

-- =============================================================================
-- 6. RLS, LEAST-PRIVILEGE GRANTS & PRIVATE DENY POLICIES
-- =============================================================================
DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'instadm_rule_versions',
    'instadm_workspace_invitations',
    'instadm_contacts',
    'instadm_tracked_links',
    'instadm_inbound_events',
    'instadm_deliveries',
    'instadm_delivery_actions',
    'instadm_once_per_contact',
    'instadm_link_clicks',
    'instadm_buffer_integrations',
    'instadm_media_cache',
    'instadm_webhook_status',
    'instadm_audit_logs'
  ] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', v_tbl);
    EXECUTE pg_catalog.format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM PUBLIC, anon, authenticated;', v_tbl);
    EXECUTE pg_catalog.format('GRANT ALL PRIVILEGES ON TABLE public.%I TO service_role;', v_tbl);
  END LOOP;

  FOREACH v_tbl IN ARRAY ARRAY[
    'oauth_nonces',
    'creator_security',
    'mfa_used_codes',
    'buffer_credentials',
    'instadm_worker_leases',
    'instadm_inbound_queue',
    'instadm_outbound_queue',
    'instadm_rate_windows'
  ] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE private_integrations.%I ENABLE ROW LEVEL SECURITY;', v_tbl);
    EXECUTE pg_catalog.format('REVOKE ALL PRIVILEGES ON TABLE private_integrations.%I FROM PUBLIC, anon, authenticated;', v_tbl);
    EXECUTE pg_catalog.format('GRANT ALL PRIVILEGES ON TABLE private_integrations.%I TO service_role;', v_tbl);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS deny_all_client_access ON private_integrations.%I;', v_tbl);
    EXECUTE pg_catalog.format(
      'CREATE POLICY deny_all_client_access ON private_integrations.%I FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);',
      v_tbl
    );
  END LOOP;
END;
$$;

-- Least-privilege client SELECT grants (token_hash omitted from authenticated on invitations)
GRANT SELECT (id, workspace_id, email, role, invited_by, accepted_by, accepted_at, revoked_at, expires_at, created_at)
  ON public.instadm_workspace_invitations TO authenticated;

GRANT SELECT ON
  public.instadm_rule_versions,
  public.instadm_contacts,
  public.instadm_tracked_links,
  public.instadm_inbound_events,
  public.instadm_deliveries,
  public.instadm_delivery_actions,
  public.instadm_once_per_contact,
  public.instadm_link_clicks,
  public.instadm_buffer_integrations,
  public.instadm_media_cache,
  public.instadm_webhook_status,
  public.instadm_audit_logs
  TO authenticated;

-- Strict tenant & admin RLS policies (TO authenticated only)
DROP POLICY IF EXISTS "members_or_admin_read_instadm_rule_versions" ON public.instadm_rule_versions;
CREATE POLICY "members_or_admin_read_instadm_rule_versions"
  ON public.instadm_rule_versions FOR SELECT TO authenticated
  USING (public.is_active_workspace_member(workspace_id) OR public.has_admin_permission('automation.read'));

DROP POLICY IF EXISTS "admins_read_instadm_invitations" ON public.instadm_workspace_invitations;
CREATE POLICY "admins_read_instadm_invitations"
  ON public.instadm_workspace_invitations FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.workspace_members wm
       WHERE wm.workspace_id = instadm_workspace_invitations.workspace_id
         AND wm.user_id = (SELECT auth.uid())
         AND wm.status = 'active'
         AND wm.role IN ('owner', 'admin')
    )
    OR public.has_admin_permission('workspaces.read')
  );

DROP POLICY IF EXISTS "members_or_admin_read_instadm_contacts" ON public.instadm_contacts;
CREATE POLICY "members_or_admin_read_instadm_contacts"
  ON public.instadm_contacts FOR SELECT TO authenticated
  USING (public.is_active_workspace_member(workspace_id) OR public.has_admin_permission('automation.read'));

DROP POLICY IF EXISTS "members_or_admin_read_instadm_tracked_links" ON public.instadm_tracked_links;
CREATE POLICY "members_or_admin_read_instadm_tracked_links"
  ON public.instadm_tracked_links FOR SELECT TO authenticated
  USING (public.is_active_workspace_member(workspace_id) OR public.has_admin_permission('automation.read'));

DROP POLICY IF EXISTS "members_or_admin_read_instadm_inbound_events" ON public.instadm_inbound_events;
CREATE POLICY "members_or_admin_read_instadm_inbound_events"
  ON public.instadm_inbound_events FOR SELECT TO authenticated
  USING (
    (workspace_id IS NOT NULL AND public.is_active_workspace_member(workspace_id))
    OR public.has_admin_permission('webhooks.read')
    OR public.has_admin_permission('automation.read')
  );

DROP POLICY IF EXISTS "members_or_admin_read_instadm_deliveries" ON public.instadm_deliveries;
CREATE POLICY "members_or_admin_read_instadm_deliveries"
  ON public.instadm_deliveries FOR SELECT TO authenticated
  USING (public.is_active_workspace_member(workspace_id) OR public.has_admin_permission('automation.read'));

DROP POLICY IF EXISTS "members_or_admin_read_instadm_delivery_actions" ON public.instadm_delivery_actions;
CREATE POLICY "members_or_admin_read_instadm_delivery_actions"
  ON public.instadm_delivery_actions FOR SELECT TO authenticated
  USING (public.is_active_workspace_member(workspace_id) OR public.has_admin_permission('automation.read'));

DROP POLICY IF EXISTS "members_or_admin_read_instadm_once_per_contact" ON public.instadm_once_per_contact;
CREATE POLICY "members_or_admin_read_instadm_once_per_contact"
  ON public.instadm_once_per_contact FOR SELECT TO authenticated
  USING (public.is_active_workspace_member(workspace_id) OR public.has_admin_permission('automation.read'));

DROP POLICY IF EXISTS "members_or_admin_read_instadm_link_clicks" ON public.instadm_link_clicks;
CREATE POLICY "members_or_admin_read_instadm_link_clicks"
  ON public.instadm_link_clicks FOR SELECT TO authenticated
  USING (public.is_active_workspace_member(workspace_id) OR public.has_admin_permission('automation.read'));

DROP POLICY IF EXISTS "members_or_admin_read_instadm_buffer" ON public.instadm_buffer_integrations;
CREATE POLICY "members_or_admin_read_instadm_buffer"
  ON public.instadm_buffer_integrations FOR SELECT TO authenticated
  USING (public.is_active_workspace_member(workspace_id) OR public.has_admin_permission('automation.read'));

DROP POLICY IF EXISTS "members_or_admin_read_instadm_media_cache" ON public.instadm_media_cache;
CREATE POLICY "members_or_admin_read_instadm_media_cache"
  ON public.instadm_media_cache FOR SELECT TO authenticated
  USING (public.is_active_workspace_member(workspace_id) OR public.has_admin_permission('automation.read'));

DROP POLICY IF EXISTS "admin_read_instadm_webhook_status" ON public.instadm_webhook_status;
CREATE POLICY "admin_read_instadm_webhook_status"
  ON public.instadm_webhook_status FOR SELECT TO authenticated
  USING (
    public.has_admin_permission('webhooks.read')
    OR public.has_admin_permission('automation.read')
    OR public.has_admin_permission('admin.dashboard.read')
  );

DROP POLICY IF EXISTS "members_or_admin_read_instadm_audit_logs" ON public.instadm_audit_logs;
CREATE POLICY "members_or_admin_read_instadm_audit_logs"
  ON public.instadm_audit_logs FOR SELECT TO authenticated
  USING (
    public.is_active_workspace_member(workspace_id)
    OR public.has_admin_permission('audit.read')
    OR public.has_admin_permission('automation.read')
  );

-- =============================================================================
-- 7. SERVER-ONLY ATOMIC RPCs (Queues, Leases, Fencing, Rate Limit, OAuth Nonce)
-- =============================================================================

-- 7.1 Immutable Rule Snapshot Versioning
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
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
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

-- 7.2 Single-Use OAuth State Nonce Issue & Consume
CREATE OR REPLACE FUNCTION public.instadm_issue_oauth_nonce(
  p_nonce_hash TEXT,
  p_workspace_id UUID,
  p_user_id UUID,
  p_channel_type TEXT DEFAULT 'instagram',
  p_login_product TEXT DEFAULT 'instagram_login',
  p_redirect_to TEXT DEFAULT NULL,
  p_ttl_seconds INTEGER DEFAULT 600
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_ttl_seconds, 600), 60), 1800);
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_nonce_hash IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_nonce_hash)) < 32 THEN
    RAISE EXCEPTION 'Invalid OAuth nonce hash.' USING ERRCODE = '22023';
  END IF;

  DELETE FROM private_integrations.oauth_nonces
   WHERE expires_at < v_now - INTERVAL '1 day';

  INSERT INTO private_integrations.oauth_nonces (
    nonce_hash, workspace_id, user_id, channel_type, login_product, redirect_to, expires_at
  ) VALUES (
    pg_catalog.btrim(p_nonce_hash), p_workspace_id, p_user_id,
    p_channel_type, p_login_product, p_redirect_to,
    v_now + pg_catalog.make_interval(secs => v_ttl::double precision)
  );

  RETURN jsonb_build_object('ok', true, 'expires_at', v_now + pg_catalog.make_interval(secs => v_ttl::double precision));
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_issue_oauth_nonce(TEXT, UUID, UUID, TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_issue_oauth_nonce(TEXT, UUID, UUID, TEXT, TEXT, TEXT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_consume_oauth_nonce(
  p_nonce_hash TEXT,
  p_workspace_id UUID,
  p_user_id UUID,
  p_channel_type TEXT DEFAULT 'instagram'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.oauth_nonces%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.oauth_nonces
   WHERE nonce_hash = pg_catalog.btrim(COALESCE(p_nonce_hash, ''))
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_NOT_FOUND');
  END IF;
  IF v_row.consumed_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_ALREADY_CONSUMED');
  END IF;
  IF v_row.expires_at <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_EXPIRED');
  END IF;
  IF v_row.workspace_id <> p_workspace_id OR v_row.user_id <> p_user_id OR v_row.channel_type <> p_channel_type THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_BINDING_MISMATCH');
  END IF;

  UPDATE private_integrations.oauth_nonces
     SET consumed_at = v_now
   WHERE nonce_hash = v_row.nonce_hash;

  RETURN jsonb_build_object(
    'ok', true,
    'workspace_id', v_row.workspace_id,
    'user_id', v_row.user_id,
    'login_product', v_row.login_product,
    'redirect_to', v_row.redirect_to
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_consume_oauth_nonce(TEXT, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_consume_oauth_nonce(TEXT, UUID, UUID, TEXT) TO service_role;

-- 7.3 Replay-Safe Creator MFA Single-Use Window Guard
CREATE OR REPLACE FUNCTION public.instadm_consume_mfa_code(
  p_user_id UUID,
  p_code_hash TEXT,
  p_window_seconds INTEGER DEFAULT 120
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_window_seconds, 120), 30), 600);
  v_inserted TEXT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  DELETE FROM private_integrations.mfa_used_codes
   WHERE user_id = p_user_id AND expires_at <= v_now;

  INSERT INTO private_integrations.mfa_used_codes (user_id, code_hash, expires_at)
  VALUES (p_user_id, p_code_hash, v_now + pg_catalog.make_interval(secs => v_ttl::double precision))
  ON CONFLICT (user_id, code_hash) DO NOTHING
  RETURNING code_hash INTO v_inserted;

  RETURN v_inserted IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_consume_mfa_code(UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_consume_mfa_code(UUID, TEXT, INTEGER) TO service_role;

-- 7.4 Transactional Inbound Webhook Enqueue (Atomic Dedup + Queue Row)
CREATE OR REPLACE FUNCTION public.instadm_enqueue_inbound_event(
  p_workspace_id UUID,
  p_connection_id UUID,
  p_channel_type TEXT,
  p_provider_mode TEXT,
  p_event_kind TEXT,
  p_external_account_id TEXT,
  p_external_event_id TEXT,
  p_dedup_key TEXT,
  p_payload JSONB,
  p_signature_verified BOOLEAN,
  p_event_occurred_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_event_id UUID;
  v_job_id UUID;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_provider_mode = 'live' AND p_signature_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'Live inbound webhooks must have verified signatures before enqueueing.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.instadm_inbound_events (
    workspace_id, connection_id, channel_type, provider_mode, event_kind,
    external_account_id, external_event_id, dedup_key, signature_verified,
    status, payload, event_occurred_at, received_at
  ) VALUES (
    p_workspace_id, p_connection_id, p_channel_type, p_provider_mode, p_event_kind,
    p_external_account_id, p_external_event_id, p_dedup_key, p_signature_verified,
    'queued', COALESCE(p_payload, '{}'::JSONB), p_event_occurred_at, v_now
  )
  ON CONFLICT (dedup_key) DO NOTHING
  RETURNING id INTO v_event_id;

  IF v_event_id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'duplicate', true);
  END IF;

  INSERT INTO private_integrations.instadm_inbound_queue (
    inbound_event_id, workspace_id, connection_id, idempotency_key,
    status, available_at, created_at, updated_at
  ) VALUES (
    v_event_id, p_workspace_id, p_connection_id, 'inbound:' || p_dedup_key,
    'ready', v_now, v_now, v_now
  )
  RETURNING id INTO v_job_id;

  RETURN jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'inbound_event_id', v_event_id,
    'job_id', v_job_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_enqueue_inbound_event(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_enqueue_inbound_event(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, TIMESTAMPTZ) TO service_role;

-- 7.5 Fenced Worker Heartbeat & Inbound Claim/Complete/Fail
CREATE OR REPLACE FUNCTION public.instadm_worker_heartbeat(
  p_worker_id TEXT,
  p_queue_name TEXT DEFAULT 'all',
  p_lease_seconds INTEGER DEFAULT 90,
  p_hostname TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_lease_secs INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 90), 15), 600);
  v_exp TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_lease_secs::double precision);
  v_epoch BIGINT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO private_integrations.instadm_worker_leases (
    worker_id, queue_name, fence_epoch, hostname, started_at, last_heartbeat_at, lease_expires_at, status
  ) VALUES (
    p_worker_id, p_queue_name, 1, p_hostname, v_now, v_now, v_exp, 'active'
  )
  ON CONFLICT (worker_id) DO UPDATE
    SET queue_name = EXCLUDED.queue_name,
        hostname = COALESCE(EXCLUDED.hostname, private_integrations.instadm_worker_leases.hostname),
        last_heartbeat_at = v_now,
        lease_expires_at = v_exp,
        status = 'active'
  RETURNING fence_epoch INTO v_epoch;

  RETURN jsonb_build_object('ok', true, 'worker_id', p_worker_id, 'fence_epoch', v_epoch, 'lease_expires_at', v_exp);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_worker_heartbeat(TEXT, TEXT, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_worker_heartbeat(TEXT, TEXT, INTEGER, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_claim_inbound_jobs(
  p_worker_id TEXT,
  p_batch_size INTEGER DEFAULT 10,
  p_lease_seconds INTEGER DEFAULT 60,
  p_hostname TEXT DEFAULT NULL
)
RETURNS TABLE(
  id UUID,
  inbound_event_id UUID,
  workspace_id UUID,
  connection_id UUID,
  idempotency_key TEXT,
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
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  PERFORM public.instadm_worker_heartbeat(p_worker_id, 'inbound', GREATEST(v_lease_secs, 90), p_hostname);

  RETURN QUERY
  WITH candidate AS (
    SELECT q.id
      FROM private_integrations.instadm_inbound_queue q
     WHERE (
         (q.status IN ('ready', 'delayed') AND q.available_at <= v_now)
         OR (q.status = 'leased' AND q.lease_expires_at <= v_now)
       )
       AND q.attempt_count < q.max_attempts
     ORDER BY q.priority ASC, q.available_at ASC, q.created_at ASC
     LIMIT v_limit
     FOR UPDATE OF q SKIP LOCKED
  ),
  claimed AS (
    UPDATE private_integrations.instadm_inbound_queue t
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
  )
  SELECT
    cl.id,
    cl.inbound_event_id,
    cl.workspace_id,
    cl.connection_id,
    cl.idempotency_key,
    cl.attempt_count,
    cl.max_attempts,
    cl.lease_token,
    cl.fence_token,
    cl.available_at,
    cl.lease_expires_at
  FROM claimed cl;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_claim_inbound_jobs(TEXT, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_claim_inbound_jobs(TEXT, INTEGER, INTEGER, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_complete_inbound_job(
  p_job_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_event_status TEXT DEFAULT 'processed'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_event_id UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_event_status NOT IN ('processed', 'ignored') THEN
    RAISE EXCEPTION 'Invalid completion event status: %', p_event_status USING ERRCODE = '22023';
  END IF;

  UPDATE private_integrations.instadm_inbound_queue q
     SET status = 'completed',
         completed_at = v_now,
         updated_at = v_now
   WHERE q.id = p_job_id
     AND q.status = 'leased'
     AND q.lease_owner = p_worker_id
     AND q.lease_token = p_lease_token
     AND q.fence_token = p_fence_token
     AND q.lease_expires_at > v_now
  RETURNING q.inbound_event_id INTO v_event_id;

  IF v_event_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LEASE_FENCE_LOST');
  END IF;

  UPDATE public.instadm_inbound_events
     SET status = p_event_status,
         processed_at = v_now
   WHERE id = v_event_id;

  UPDATE private_integrations.instadm_worker_leases
     SET processed_count = processed_count + 1,
         last_heartbeat_at = v_now
   WHERE worker_id = p_worker_id;

  RETURN jsonb_build_object('ok', true, 'job_id', p_job_id, 'inbound_event_id', v_event_id, 'event_status', p_event_status);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_complete_inbound_job(UUID, TEXT, UUID, BIGINT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_complete_inbound_job(UUID, TEXT, UUID, BIGINT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_fail_inbound_job(
  p_job_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_error_code TEXT,
  p_error_message TEXT,
  p_retryable BOOLEAN DEFAULT TRUE,
  p_backoff_seconds INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_backoff INTEGER := LEAST(GREATEST(COALESCE(p_backoff_seconds, 30), 1), 3600);
  v_row private_integrations.instadm_inbound_queue%ROWTYPE;
  v_dead BOOLEAN;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.instadm_inbound_queue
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

  v_dead := (NOT COALESCE(p_retryable, TRUE)) OR (v_row.attempt_count >= v_row.max_attempts);

  UPDATE private_integrations.instadm_inbound_queue
     SET status = CASE WHEN v_dead THEN 'dead_letter' ELSE 'delayed' END,
         available_at = CASE WHEN v_dead THEN v_row.available_at ELSE v_now + pg_catalog.make_interval(secs => v_backoff::double precision) END,
         lease_owner = NULL,
         lease_token = NULL,
         lease_expires_at = NULL,
         last_error_code = pg_catalog.left(COALESCE(p_error_code, 'UNKNOWN'), 120),
         last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
         dead_lettered_at = CASE WHEN v_dead THEN v_now ELSE NULL END,
         updated_at = v_now
   WHERE id = v_row.id;

  IF v_dead THEN
    UPDATE public.instadm_inbound_events
       SET status = 'failed',
           processed_at = v_now
     WHERE id = v_row.inbound_event_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'status', CASE WHEN v_dead THEN 'dead_letter' ELSE 'delayed' END,
    'attempt_count', v_row.attempt_count,
    'max_attempts', v_row.max_attempts
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_fail_inbound_job(UUID, TEXT, UUID, BIGINT, TEXT, TEXT, BOOLEAN, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_fail_inbound_job(UUID, TEXT, UUID, BIGINT, TEXT, TEXT, BOOLEAN, INTEGER) TO service_role;

-- 7.6 Transactional Outbound Enqueue (+ Atomic Once-Per-Contact Guard), Claim, Renew, Rate Slot & Finish
CREATE OR REPLACE FUNCTION public.instadm_enqueue_outbound_delivery(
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
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.instadm_deliveries (
    workspace_id, connection_id, rule_id, rule_version_id, inbound_event_id,
    contact_id, contact_external_id, trigger_kind, external_event_id, dedup_key,
    stage, status, matched_keyword, rendered_payload, scheduled_at, created_at, updated_at
  ) VALUES (
    p_workspace_id, p_connection_id, p_rule_id, p_rule_version_id, p_inbound_event_id,
    p_contact_id, p_contact_external_id, p_trigger_kind, p_external_event_id, p_dedup_key,
    p_stage, 'QUEUED', p_matched_keyword, COALESCE(p_rendered_payload, '{}'::JSONB), v_sched, v_now, v_now
  )
  ON CONFLICT (dedup_key) DO NOTHING
  RETURNING id INTO v_delivery_id;

  IF v_delivery_id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'duplicate', true, 'code', 'DUPLICATE_DELIVERY');
  END IF;

  IF COALESCE(p_once_per_contact, TRUE) IS TRUE AND p_rule_id IS NOT NULL AND p_contact_id IS NOT NULL THEN
    INSERT INTO public.instadm_once_per_contact (
      rule_id, workspace_id, contact_id, delivery_id, created_at
    ) VALUES (
      p_rule_id, p_workspace_id, p_contact_id, v_delivery_id, v_now
    )
    ON CONFLICT (rule_id, contact_id) DO NOTHING
    RETURNING rule_id INTO v_claimed_rule;

    IF v_claimed_rule IS NULL THEN
      UPDATE public.instadm_deliveries
         SET status = 'SKIPPED',
             stage = 'COMPLETED',
             last_error_code = 'ONCE_PER_CONTACT',
             last_error_message = 'Contact already received this automation.',
             updated_at = v_now
       WHERE id = v_delivery_id;

      RETURN jsonb_build_object(
        'ok', true,
        'duplicate', false,
        'skipped', true,
        'reason', 'ONCE_PER_CONTACT',
        'delivery_id', v_delivery_id
      );
    END IF;
  END IF;

  INSERT INTO private_integrations.instadm_outbound_queue (
    delivery_id, workspace_id, connection_id, idempotency_key,
    status, available_at, created_at, updated_at
  ) VALUES (
    v_delivery_id, p_workspace_id, p_connection_id, 'outbound:' || p_dedup_key,
    'ready', v_sched, v_now, v_now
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

REVOKE ALL ON FUNCTION public.instadm_enqueue_outbound_delivery(UUID, UUID, UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, JSONB, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_enqueue_outbound_delivery(UUID, UUID, UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, JSONB, TEXT, TIMESTAMPTZ) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_release_once_per_contact(
  p_rule_id UUID,
  p_contact_id UUID,
  p_delivery_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.instadm_once_per_contact
   WHERE rule_id = p_rule_id
     AND contact_id = p_contact_id
     AND delivery_id = p_delivery_id
  RETURNING rule_id INTO v_deleted;

  RETURN v_deleted IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_release_once_per_contact(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_release_once_per_contact(UUID, UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_claim_outbound_jobs(
  p_worker_id TEXT,
  p_batch_size INTEGER DEFAULT 10,
  p_lease_seconds INTEGER DEFAULT 60,
  p_hostname TEXT DEFAULT NULL
)
RETURNS TABLE(
  id UUID,
  delivery_id UUID,
  workspace_id UUID,
  connection_id UUID,
  idempotency_key TEXT,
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
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  PERFORM public.instadm_worker_heartbeat(p_worker_id, 'outbound', GREATEST(v_lease_secs, 90), p_hostname);

  RETURN QUERY
  WITH candidate AS (
    SELECT q.id
      FROM private_integrations.instadm_outbound_queue q
     WHERE (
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
  )
  SELECT
    cl.id,
    cl.delivery_id,
    cl.workspace_id,
    cl.connection_id,
    cl.idempotency_key,
    cl.attempt_count,
    cl.max_attempts,
    cl.lease_token,
    cl.fence_token,
    cl.available_at,
    cl.lease_expires_at
  FROM claimed cl;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_claim_outbound_jobs(TEXT, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_claim_outbound_jobs(TEXT, INTEGER, INTEGER, TEXT) TO service_role;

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
  v_lease_secs INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 5), 600);
  v_new_exp TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_lease_secs::double precision);
  v_id UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  UPDATE private_integrations.instadm_outbound_queue
     SET lease_expires_at = v_new_exp,
         updated_at = v_now
   WHERE id = p_job_id
     AND status = 'leased'
     AND lease_owner = p_worker_id
     AND lease_token = p_lease_token
     AND fence_token = p_fence_token
     AND lease_expires_at > v_now
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LEASE_FENCE_LOST');
  END IF;

  UPDATE private_integrations.instadm_worker_leases
     SET last_heartbeat_at = v_now,
         lease_expires_at = GREATEST(lease_expires_at, v_new_exp)
   WHERE worker_id = p_worker_id;

  RETURN jsonb_build_object('ok', true, 'lease_expires_at', v_new_exp);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_renew_outbound_lease(UUID, TEXT, UUID, BIGINT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_renew_outbound_lease(UUID, TEXT, UUID, BIGINT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_acquire_account_rate_slot(
  p_connection_id UUID,
  p_delivery_id UUID DEFAULT NULL,
  p_max_per_hour INTEGER DEFAULT 750
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_conn public.instagram_connections%ROWTYPE;
  v_live_enabled BOOLEAN := FALSE;
  v_dispatch_kill BOOLEAN := FALSE;
  v_ceiling INTEGER;
  v_used INTEGER;
  v_oldest_exp TIMESTAMPTZ;
  v_retry_secs INTEGER;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pg_catalog.bool_or(is_enabled), FALSE)
    INTO v_dispatch_kill
    FROM public.feature_flags
   WHERE key = 'killswitch.automation_dispatch';
  IF v_dispatch_kill THEN
    RETURN jsonb_build_object('allowed', false, 'code', 'DISPATCH_KILLSWITCH_ACTIVE');
  END IF;

  SELECT * INTO v_conn
    FROM public.instagram_connections
   WHERE id = p_connection_id
   FOR UPDATE;
  IF NOT FOUND OR v_conn.status <> 'connected' OR v_conn.is_paused = TRUE THEN
    RETURN jsonb_build_object('allowed', false, 'code', 'CONNECTION_NOT_ELIGIBLE');
  END IF;

  -- Keep live Instagram automation fail-closed disabled until sandbox/security sign-off flips the flag.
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

  SELECT count(*)::INTEGER, pg_catalog.min(window_expires_at)
    INTO v_used, v_oldest_exp
    FROM private_integrations.instadm_rate_windows
   WHERE connection_id = p_connection_id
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
    connection_id, delivery_id, sent_at, window_expires_at
  ) VALUES (
    p_connection_id, p_delivery_id, v_now, v_now + INTERVAL '1 hour'
  );

  RETURN jsonb_build_object(
    'allowed', true,
    'used', v_used + 1,
    'ceiling', v_ceiling
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_acquire_account_rate_slot(UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_acquire_account_rate_slot(UUID, UUID, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_reschedule_outbound_rate_limited(
  p_job_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_next_available_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_next TIMESTAMPTZ := GREATEST(COALESCE(p_next_available_at, v_now + INTERVAL '60 seconds'), v_now + INTERVAL '1 second');
  v_id UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  UPDATE private_integrations.instadm_outbound_queue t
     SET status = 'delayed',
         available_at = v_next,
         attempt_count = GREATEST(0, t.attempt_count - 1),
         lease_owner = NULL,
         lease_token = NULL,
         lease_expires_at = NULL,
         last_error_code = 'HOURLY_RATE_LIMIT_DELAYED',
         updated_at = v_now
   WHERE t.id = p_job_id
     AND t.status = 'leased'
     AND t.lease_owner = p_worker_id
     AND t.lease_token = p_lease_token
     AND t.fence_token = p_fence_token
     AND t.lease_expires_at > v_now
  RETURNING t.id INTO v_id;

  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LEASE_FENCE_LOST');
  END IF;

  RETURN jsonb_build_object('ok', true, 'available_at', v_next);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_reschedule_outbound_rate_limited(UUID, TEXT, UUID, BIGINT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_reschedule_outbound_rate_limited(UUID, TEXT, UUID, BIGINT, TIMESTAMPTZ) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_finish_outbound_job(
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
  p_retry_after_seconds INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.instadm_outbound_queue%ROWTYPE;
  v_backoff INTEGER := LEAST(GREATEST(COALESCE(p_retry_after_seconds, 30), 1), 3600);
  v_next_queue_status TEXT;
  v_next_deliv_status TEXT;
  v_next_stage TEXT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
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

  IF p_outcome IN ('sent', 'awaiting_response', 'skipped', 'canceled') THEN
    v_next_queue_status := 'completed';
    v_next_deliv_status := COALESCE(p_delivery_status, CASE p_outcome
      WHEN 'sent' THEN 'SENT'
      WHEN 'awaiting_response' THEN 'AWAITING_RESPONSE'
      WHEN 'skipped' THEN 'SKIPPED'
      ELSE 'CANCELED'
    END);
    v_next_stage := COALESCE(p_delivery_stage, CASE p_outcome WHEN 'awaiting_response' THEN 'AWAITING_OPENING' ELSE 'COMPLETED' END);

    UPDATE private_integrations.instadm_outbound_queue
       SET status = 'completed',
           completed_at = v_now,
           updated_at = v_now
     WHERE id = v_row.id;

    UPDATE public.instadm_deliveries
       SET status = v_next_deliv_status,
           stage = v_next_stage,
           provider_message_id = COALESCE(p_provider_message_id, provider_message_id),
           sent_at = CASE WHEN v_next_deliv_status = 'SENT' THEN COALESCE(sent_at, v_now) ELSE sent_at END,
           last_error_code = CASE WHEN p_outcome IN ('skipped', 'canceled') THEN p_error_code ELSE NULL END,
           last_error_message = CASE WHEN p_outcome IN ('skipped', 'canceled') THEN pg_catalog.left(COALESCE(p_error_message, ''), 500) ELSE NULL END,
           attempt_count = v_row.attempt_count,
           updated_at = v_now
     WHERE id = v_row.delivery_id;

    UPDATE private_integrations.instadm_worker_leases
       SET processed_count = processed_count + 1,
           last_heartbeat_at = v_now
     WHERE worker_id = p_worker_id;

  ELSIF p_outcome = 'outcome_unknown' THEN
    -- Never auto-retry uncertain Meta sends! Mark explicitly for operator inspection/reconciliation.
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
           attempt_count = v_row.attempt_count,
           updated_at = v_now
     WHERE id = v_row.delivery_id;

  ELSIF p_outcome = 'permanent_error' OR v_row.attempt_count >= v_row.max_attempts THEN
    v_next_queue_status := 'dead_letter';
    v_next_deliv_status := 'FAILED';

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
           last_error_code = pg_catalog.left(COALESCE(p_error_code, 'PERMANENT_ERROR'), 120),
           last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
           attempt_count = v_row.attempt_count,
           updated_at = v_now
     WHERE id = v_row.delivery_id;

  ELSE
    v_next_queue_status := 'delayed';
    v_next_deliv_status := 'QUEUED';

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
       SET status = 'QUEUED',
           last_error_code = pg_catalog.left(COALESCE(p_error_code, 'TRANSIENT_ERROR'), 120),
           last_error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500),
           attempt_count = v_row.attempt_count,
           updated_at = v_now
     WHERE id = v_row.delivery_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'queue_status', v_next_queue_status,
    'delivery_status', v_next_deliv_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_finish_outbound_job(UUID, TEXT, UUID, BIGINT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_finish_outbound_job(UUID, TEXT, UUID, BIGINT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER) TO service_role;

-- 7.7 Expired Exhausted-Lease Reaper & Explicit Dead-Letter Recovery
CREATE OR REPLACE FUNCTION public.instadm_reclaim_expired_leases()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_inbound INTEGER := 0;
  v_outbound INTEGER := 0;
  v_out_delivery_ids UUID[];
  v_in_event_ids UUID[];
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  WITH dead_in AS (
    UPDATE private_integrations.instadm_inbound_queue q
       SET status = 'dead_letter',
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           last_error_code = 'LEASE_EXHAUSTED',
           last_error_message = 'Worker lease expired at max_attempts.',
           dead_lettered_at = v_now,
           updated_at = v_now
     WHERE q.status = 'leased'
       AND q.lease_expires_at <= v_now
       AND q.attempt_count >= q.max_attempts
    RETURNING q.inbound_event_id
  )
  SELECT pg_catalog.count(*)::INTEGER, COALESCE(pg_catalog.array_agg(inbound_event_id), ARRAY[]::UUID[])
    INTO v_inbound, v_in_event_ids
    FROM dead_in;

  IF pg_catalog.cardinality(v_in_event_ids) > 0 THEN
    UPDATE public.instadm_inbound_events
       SET status = 'failed', processed_at = v_now
     WHERE id = ANY(v_in_event_ids);
  END IF;

  WITH dead_out AS (
    UPDATE private_integrations.instadm_outbound_queue q
       SET status = 'dead_letter',
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           last_error_code = 'LEASE_EXHAUSTED',
           last_error_message = 'Worker lease expired at max_attempts.',
           dead_lettered_at = v_now,
           updated_at = v_now
     WHERE q.status = 'leased'
       AND q.lease_expires_at <= v_now
       AND q.attempt_count >= q.max_attempts
    RETURNING q.delivery_id
  )
  SELECT pg_catalog.count(*)::INTEGER, COALESCE(pg_catalog.array_agg(delivery_id), ARRAY[]::UUID[])
    INTO v_outbound, v_out_delivery_ids
    FROM dead_out;

  IF pg_catalog.cardinality(v_out_delivery_ids) > 0 THEN
    UPDATE public.instadm_deliveries
       SET status = 'FAILED',
           last_error_code = 'LEASE_EXHAUSTED',
           last_error_message = 'Worker lease expired at max_attempts.',
           updated_at = v_now
     WHERE id = ANY(v_out_delivery_ids);
  END IF;

  UPDATE private_integrations.instadm_worker_leases
     SET status = 'stopped'
   WHERE status = 'active' AND lease_expires_at <= v_now;

  RETURN jsonb_build_object('reclaimed_inbound', v_inbound, 'reclaimed_outbound', v_outbound);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_reclaim_expired_leases() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_reclaim_expired_leases() TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_replay_dead_letter_jobs(
  p_queue TEXT,
  p_job_ids UUID[] DEFAULT NULL,
  p_max_jobs INTEGER DEFAULT 25
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_max_jobs, 25), 1), 100);
  v_replayed INTEGER := 0;
  v_delivery_ids UUID[];
  v_event_ids UUID[];
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_queue NOT IN ('inbound', 'outbound') THEN
    RAISE EXCEPTION 'Invalid queue name: %', p_queue USING ERRCODE = '22023';
  END IF;

  IF p_queue = 'inbound' THEN
    WITH picked AS (
      SELECT id
        FROM private_integrations.instadm_inbound_queue
       WHERE status = 'dead_letter'
         AND (p_job_ids IS NULL OR id = ANY(p_job_ids))
       ORDER BY dead_lettered_at ASC NULLS LAST, created_at ASC
       LIMIT v_limit
       FOR UPDATE SKIP LOCKED
    ),
    updated AS (
      UPDATE private_integrations.instadm_inbound_queue q
         SET status = 'ready',
             attempt_count = 0,
             available_at = v_now,
             lease_owner = NULL,
             lease_token = NULL,
             lease_expires_at = NULL,
             dead_lettered_at = NULL,
             updated_at = v_now
        FROM picked p
       WHERE q.id = p.id
       RETURNING q.inbound_event_id
    )
    SELECT pg_catalog.count(*)::INTEGER, COALESCE(pg_catalog.array_agg(inbound_event_id), ARRAY[]::UUID[])
      INTO v_replayed, v_event_ids
      FROM updated;

    IF pg_catalog.cardinality(v_event_ids) > 0 THEN
      UPDATE public.instadm_inbound_events
         SET status = 'queued', processed_at = NULL
       WHERE id = ANY(v_event_ids);
    END IF;
  ELSE
    -- Strictly replay dead_letter jobs ONLY; outcome_unknown is excluded to prevent duplicate Meta sends.
    WITH picked AS (
      SELECT id
        FROM private_integrations.instadm_outbound_queue
       WHERE status = 'dead_letter'
         AND (p_job_ids IS NULL OR id = ANY(p_job_ids))
       ORDER BY dead_lettered_at ASC NULLS LAST, created_at ASC
       LIMIT v_limit
       FOR UPDATE SKIP LOCKED
    ),
    updated AS (
      UPDATE private_integrations.instadm_outbound_queue q
         SET status = 'ready',
             attempt_count = 0,
             available_at = v_now,
             lease_owner = NULL,
             lease_token = NULL,
             lease_expires_at = NULL,
             dead_lettered_at = NULL,
             updated_at = v_now
        FROM picked p
       WHERE q.id = p.id
       RETURNING q.delivery_id
    )
    SELECT pg_catalog.count(*)::INTEGER, COALESCE(pg_catalog.array_agg(delivery_id), ARRAY[]::UUID[])
      INTO v_replayed, v_delivery_ids
      FROM updated;

    IF pg_catalog.cardinality(v_delivery_ids) > 0 THEN
      UPDATE public.instadm_deliveries
         SET status = 'QUEUED', updated_at = v_now
       WHERE id = ANY(v_delivery_ids);
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true, 'queue', p_queue, 'replayed', v_replayed);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_replay_dead_letter_jobs(TEXT, UUID[], INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_replay_dead_letter_jobs(TEXT, UUID[], INTEGER) TO service_role;

-- 7.8 Admin / Ops Queue & Worker Health Snapshot for InstaDM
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
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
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
  ) INTO v_inbound
  FROM private_integrations.instadm_inbound_queue;

  SELECT jsonb_build_object(
    'ready', pg_catalog.count(*) FILTER (WHERE status = 'ready')::INTEGER,
    'delayed', pg_catalog.count(*) FILTER (WHERE status = 'delayed')::INTEGER,
    'leased', pg_catalog.count(*) FILTER (WHERE status = 'leased')::INTEGER,
    'completed', pg_catalog.count(*) FILTER (WHERE status = 'completed')::INTEGER,
    'dead_letter', pg_catalog.count(*) FILTER (WHERE status = 'dead_letter')::INTEGER,
    'outcome_unknown', pg_catalog.count(*) FILTER (WHERE status = 'outcome_unknown')::INTEGER,
    'expired_leases', pg_catalog.count(*) FILTER (WHERE status = 'leased' AND lease_expires_at <= v_now)::INTEGER
  ) INTO v_outbound
  FROM private_integrations.instadm_outbound_queue;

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
    'channel_type', ws.channel_type,
    'verified_at', ws.verified_at,
    'last_event_at', ws.last_event_at
  )), '[]'::JSONB)
  INTO v_webhook
  FROM public.instadm_webhook_status ws;

  RETURN jsonb_build_object(
    'observed_at', v_now,
    'inbound_queue', v_inbound,
    'outbound_queue', v_outbound,
    'active_workers', v_workers,
    'webhook_status', v_webhook
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_queue_health(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_queue_health(UUID, TEXT) TO service_role;

COMMIT;
