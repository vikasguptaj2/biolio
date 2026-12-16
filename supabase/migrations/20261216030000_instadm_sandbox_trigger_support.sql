-- =============================================================================
-- BIOLIO INSTADM PHASE 2 — SANDBOX RULE SUPPORT & STRICT LIVE LOCK
-- File: supabase/migrations/20261216030000_instadm_sandbox_trigger_support.sql
--
-- Purpose:
--   Update enforce_workspace_resource_quota() forward-only so:
--   - All Biolio Bio quotas (bio_links, bio_gallery_items, bio_blog_posts) remain
--     unchanged.
--   - Live Instagram automation connections (provider_mode = 'live') stay
--     strictly blocked with MODULE_LOCKED whenever workspace_entitlements.ig_state
--     is 'locked' (keeping live Instagram automation disabled during pilot).
--   - Sandbox connections (provider_mode = 'sandbox') can exercise rule creation
--     for local/E2E/staging verification without unlocking live Instagram traffic,
--     bounded to a conservative cap of 50 sandbox rules per active workspace.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.enforce_workspace_resource_quota()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ent           RECORD;
  v_count         INTEGER;
  v_provider_mode TEXT;
BEGIN
  SELECT * INTO v_ent
    FROM public.workspace_entitlements
   WHERE workspace_id = NEW.workspace_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MODULE_LOCKED: No entitlement projection found for workspace %', NEW.workspace_id
      USING ERRCODE = 'P0001';
  END IF;

  IF TG_TABLE_NAME = 'bio_links' THEN
    IF v_ent.bio_state = 'locked' THEN
      RAISE EXCEPTION 'MODULE_LOCKED: Biolio Bio is locked on your current plan.' USING ERRCODE = 'P0001';
    END IF;
    IF v_ent.bio_max_links IS NOT NULL THEN
      SELECT COUNT(*) INTO v_count FROM public.bio_links WHERE workspace_id = NEW.workspace_id;
      IF v_count >= v_ent.bio_max_links THEN
        RAISE EXCEPTION 'QUOTA_EXCEEDED: Bio links quota (%) reached.', v_ent.bio_max_links USING ERRCODE = 'P0001';
      END IF;
    END IF;

  ELSIF TG_TABLE_NAME = 'bio_gallery_items' THEN
    IF v_ent.bio_state = 'locked' THEN
      RAISE EXCEPTION 'MODULE_LOCKED: Biolio Bio is locked on your current plan.' USING ERRCODE = 'P0001';
    END IF;
    IF v_ent.bio_max_gallery_items IS NOT NULL THEN
      SELECT COUNT(*) INTO v_count FROM public.bio_gallery_items WHERE workspace_id = NEW.workspace_id;
      IF v_count >= v_ent.bio_max_gallery_items THEN
        RAISE EXCEPTION 'QUOTA_EXCEEDED: Bio gallery items quota (%) reached.', v_ent.bio_max_gallery_items USING ERRCODE = 'P0001';
      END IF;
    END IF;

  ELSIF TG_TABLE_NAME = 'bio_blog_posts' THEN
    IF v_ent.bio_state = 'locked' THEN
      RAISE EXCEPTION 'MODULE_LOCKED: Biolio Bio is locked on your current plan.' USING ERRCODE = 'P0001';
    END IF;
    IF v_ent.bio_max_blog_posts IS NOT NULL THEN
      SELECT COUNT(*) INTO v_count FROM public.bio_blog_posts WHERE workspace_id = NEW.workspace_id;
      IF v_count >= v_ent.bio_max_blog_posts THEN
        RAISE EXCEPTION 'QUOTA_EXCEEDED: Bio blog posts quota (%) reached.', v_ent.bio_max_blog_posts USING ERRCODE = 'P0001';
      END IF;
    END IF;

  ELSIF TG_TABLE_NAME = 'automation_rules' THEN
    SELECT ic.provider_mode
      INTO v_provider_mode
      FROM public.instagram_connections ic
     WHERE ic.id = NEW.instagram_connection_id
       AND ic.workspace_id = NEW.workspace_id;

    IF v_provider_mode = 'sandbox' THEN
      IF EXISTS (
        SELECT 1
          FROM public.workspaces w
         WHERE w.id = NEW.workspace_id
           AND w.status NOT IN ('active', 'past_due')
      ) THEN
        RAISE EXCEPTION 'WORKSPACE_INACTIVE: Workspace is not active.' USING ERRCODE = 'P0001';
      END IF;

      SELECT COUNT(*) INTO v_count
        FROM public.automation_rules ar
        JOIN public.instagram_connections ic ON ic.id = ar.instagram_connection_id
       WHERE ar.workspace_id = NEW.workspace_id
         AND ic.provider_mode = 'sandbox';

      IF v_count >= 50 THEN
        RAISE EXCEPTION 'QUOTA_EXCEEDED: Sandbox automation rules quota (50) reached.' USING ERRCODE = 'P0001';
      END IF;
    ELSE
      IF v_ent.ig_state = 'locked' THEN
        RAISE EXCEPTION 'MODULE_LOCKED: Instagram Automation is locked on your current plan.' USING ERRCODE = 'P0001';
      END IF;
      IF v_ent.automation_max_active_rules IS NOT NULL THEN
        SELECT COUNT(*) INTO v_count
          FROM public.automation_rules ar
          JOIN public.instagram_connections ic ON ic.id = ar.instagram_connection_id
         WHERE ar.workspace_id = NEW.workspace_id
           AND ic.provider_mode = 'live'
           AND (ar.is_enabled = TRUE OR ar.status = 'ACTIVE');
        IF (NEW.is_enabled IS DISTINCT FROM FALSE OR NEW.status = 'ACTIVE')
           AND v_count >= v_ent.automation_max_active_rules THEN
          RAISE EXCEPTION 'QUOTA_EXCEEDED: Active automation rules quota (%) reached.', v_ent.automation_max_active_rules USING ERRCODE = 'P0001';
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enforce_workspace_resource_quota()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_workspace_resource_quota()
  TO service_role;

COMMIT;
