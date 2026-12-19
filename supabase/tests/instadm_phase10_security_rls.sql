-- =============================================================================
-- BIOLIO INSTADM PHASE 10.3 SQL FIXTURE — AUDIT LOG RLS & ROLE MATRIX
-- File: supabase/tests/instadm_phase10_security_rls.sql
-- =============================================================================

BEGIN;

SELECT set_config('test.p10s_stamp', pg_catalog.replace(pg_catalog.gen_random_uuid()::TEXT, '-', ''), true);
SELECT set_config('test.p10s_owner_a', pg_catalog.gen_random_uuid()::TEXT, true);
SELECT set_config('test.p10s_admin_a', pg_catalog.gen_random_uuid()::TEXT, true);
SELECT set_config('test.p10s_editor_a', pg_catalog.gen_random_uuid()::TEXT, true);
SELECT set_config('test.p10s_revoked_a', pg_catalog.gen_random_uuid()::TEXT, true);
SELECT set_config('test.p10s_owner_b', pg_catalog.gen_random_uuid()::TEXT, true);
SELECT set_config('test.p10s_owner_susp', pg_catalog.gen_random_uuid()::TEXT, true);
SELECT set_config('test.p10s_ws_a', pg_catalog.gen_random_uuid()::TEXT, true);
SELECT set_config('test.p10s_ws_b', pg_catalog.gen_random_uuid()::TEXT, true);
SELECT set_config('test.p10s_ws_susp', pg_catalog.gen_random_uuid()::TEXT, true);

DO $seed_phase10s$
DECLARE
  v_stamp TEXT := current_setting('test.p10s_stamp');
  v_owner_a UUID := current_setting('test.p10s_owner_a')::UUID;
  v_admin_a UUID := current_setting('test.p10s_admin_a')::UUID;
  v_editor_a UUID := current_setting('test.p10s_editor_a')::UUID;
  v_revoked_a UUID := current_setting('test.p10s_revoked_a')::UUID;
  v_owner_b UUID := current_setting('test.p10s_owner_b')::UUID;
  v_owner_susp UUID := current_setting('test.p10s_owner_susp')::UUID;
  v_ws_a UUID := current_setting('test.p10s_ws_a')::UUID;
  v_ws_b UUID := current_setting('test.p10s_ws_b')::UUID;
  v_ws_susp UUID := current_setting('test.p10s_ws_susp')::UUID;
  v_rls BOOLEAN;
  v_forced BOOLEAN;
BEGIN
  SELECT c.relrowsecurity, c.relforcerowsecurity
    INTO v_rls, v_forced
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname = 'instadm_audit_logs';

  IF NOT COALESCE(v_rls, false) OR NOT COALESCE(v_forced, false) THEN
    RAISE EXCEPTION 'public.instadm_audit_logs must have ENABLE + FORCE ROW LEVEL SECURITY';
  END IF;

  IF has_table_privilege('anon', 'public.instadm_audit_logs', 'SELECT')
     OR has_table_privilege('authenticated', 'public.instadm_audit_logs', 'INSERT')
     OR has_table_privilege('authenticated', 'public.instadm_audit_logs', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.instadm_audit_logs', 'DELETE') THEN
    RAISE EXCEPTION 'public.instadm_audit_logs grants exceed strict least privilege';
  END IF;

  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at
  ) VALUES
    (v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p10s-oa-' || v_stamp || '@test.invalid', 'x', NOW(), NOW(), NOW()),
    (v_admin_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p10s-aa-' || v_stamp || '@test.invalid', 'x', NOW(), NOW(), NOW()),
    (v_editor_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p10s-ea-' || v_stamp || '@test.invalid', 'x', NOW(), NOW(), NOW()),
    (v_revoked_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p10s-ra-' || v_stamp || '@test.invalid', 'x', NOW(), NOW(), NOW()),
    (v_owner_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p10s-ob-' || v_stamp || '@test.invalid', 'x', NOW(), NOW(), NOW()),
    (v_owner_susp, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p10s-os-' || v_stamp || '@test.invalid', 'x', NOW(), NOW(), NOW());

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES
    (v_owner_a, 'p10s-oa-' || v_stamp || '@test.invalid', 'Owner A', 'active'),
    (v_admin_a, 'p10s-aa-' || v_stamp || '@test.invalid', 'Admin A', 'active'),
    (v_editor_a, 'p10s-ea-' || v_stamp || '@test.invalid', 'Editor A', 'active'),
    (v_revoked_a, 'p10s-ra-' || v_stamp || '@test.invalid', 'Revoked A', 'active'),
    (v_owner_b, 'p10s-ob-' || v_stamp || '@test.invalid', 'Owner B', 'active'),
    (v_owner_susp, 'p10s-os-' || v_stamp || '@test.invalid', 'Owner Susp', 'active')
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email,
        full_name = EXCLUDED.full_name,
        account_status = 'active';

  INSERT INTO public.workspaces (id, owner_id, name, slug, workspace_kind, status, intended_modules)
  VALUES
    (v_ws_a, v_owner_a, 'P10S WS A', 'p10sa-' || pg_catalog.substr(v_stamp, 1, 10), 'team', 'active', ARRAY['instagram_automation']),
    (v_ws_b, v_owner_b, 'P10S WS B', 'p10sb-' || pg_catalog.substr(v_stamp, 1, 10), 'team', 'active', ARRAY['instagram_automation']),
    (v_ws_susp, v_owner_susp, 'P10S WS S', 'p10ss-' || pg_catalog.substr(v_stamp, 1, 10), 'team', 'suspended', ARRAY['instagram_automation']);

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES
    (v_ws_a, v_owner_a, 'owner', 'active'),
    (v_ws_a, v_admin_a, 'admin', 'active'),
    (v_ws_a, v_editor_a, 'editor', 'active'),
    (v_ws_a, v_revoked_a, 'owner', 'removed'),
    (v_ws_b, v_owner_b, 'owner', 'active'),
    (v_ws_susp, v_owner_susp, 'owner', 'active')
  ON CONFLICT DO NOTHING;

  INSERT INTO public.instadm_audit_logs (workspace_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES
    (v_ws_a, v_owner_a, 'workspace.updated', 'workspace', v_ws_a::TEXT, '{"k":"a"}'::JSONB),
    (v_ws_b, v_owner_b, 'workspace.updated', 'workspace', v_ws_b::TEXT, '{"k":"b"}'::JSONB),
    (v_ws_susp, v_owner_susp, 'workspace.updated', 'workspace', v_ws_susp::TEXT, '{"k":"s"}'::JSONB);
END;
$seed_phase10s$;

-- Verify owner A sees strictly wsA (1 row)
SELECT set_config('request.jwt.claim.sub', current_setting('test.p10s_owner_a'), true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('test.p10s_owner_a'), 'role', 'authenticated')::TEXT, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_cnt INTEGER;
BEGIN
  SELECT pg_catalog.count(*)::INTEGER INTO v_cnt FROM public.instadm_audit_logs
   WHERE workspace_id IN (current_setting('test.p10s_ws_a')::UUID, current_setting('test.p10s_ws_b')::UUID);
  IF v_cnt <> 1 THEN RAISE EXCEPTION 'Owner A expected 1 audit row (wsA only), got %', v_cnt; END IF;
END;
$$;
RESET ROLE;

-- Verify admin A sees strictly wsA (1 row)
SELECT set_config('request.jwt.claim.sub', current_setting('test.p10s_admin_a'), true);
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('test.p10s_admin_a'), 'role', 'authenticated')::TEXT, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_cnt INTEGER;
BEGIN
  SELECT pg_catalog.count(*)::INTEGER INTO v_cnt FROM public.instadm_audit_logs
   WHERE workspace_id IN (current_setting('test.p10s_ws_a')::UUID, current_setting('test.p10s_ws_b')::UUID);
  IF v_cnt <> 1 THEN RAISE EXCEPTION 'Admin A expected 1 audit row (wsA only), got %', v_cnt; END IF;
END;
$$;
RESET ROLE;

-- Verify editor A (Member) sees ZERO audit rows (P0 RLS regression guard)
SELECT set_config('request.jwt.claim.sub', current_setting('test.p10s_editor_a'), true);
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('test.p10s_editor_a'), 'role', 'authenticated')::TEXT, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_cnt INTEGER;
BEGIN
  SELECT pg_catalog.count(*)::INTEGER INTO v_cnt FROM public.instadm_audit_logs
   WHERE workspace_id = current_setting('test.p10s_ws_a')::UUID;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'Editor (Member) must read 0 audit rows, got %', v_cnt; END IF;
END;
$$;
RESET ROLE;

-- Verify revoked member sees ZERO audit rows
SELECT set_config('request.jwt.claim.sub', current_setting('test.p10s_revoked_a'), true);
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('test.p10s_revoked_a'), 'role', 'authenticated')::TEXT, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_cnt INTEGER;
BEGIN
  SELECT pg_catalog.count(*)::INTEGER INTO v_cnt FROM public.instadm_audit_logs
   WHERE workspace_id = current_setting('test.p10s_ws_a')::UUID;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'Revoked member must read 0 audit rows, got %', v_cnt; END IF;
END;
$$;
RESET ROLE;

-- Verify suspended workspace owner sees ZERO audit rows
SELECT set_config('request.jwt.claim.sub', current_setting('test.p10s_owner_susp'), true);
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('test.p10s_owner_susp'), 'role', 'authenticated')::TEXT, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_cnt INTEGER;
BEGIN
  SELECT pg_catalog.count(*)::INTEGER INTO v_cnt FROM public.instadm_audit_logs
   WHERE workspace_id = current_setting('test.p10s_ws_susp')::UUID;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'Suspended workspace owner must read 0 audit rows, got %', v_cnt; END IF;
END;
$$;
RESET ROLE;

-- Verify spoofed user_metadata role='service_role' cannot bypass RLS
SELECT set_config('request.jwt.claim.sub', current_setting('test.p10s_owner_a'), true);
SELECT set_config('request.jwt.claims', json_build_object(
  'sub', current_setting('test.p10s_owner_a'),
  'role', 'authenticated',
  'user_metadata', json_build_object('role', 'service_role', 'is_admin', true)
)::TEXT, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_cnt INTEGER;
BEGIN
  SELECT pg_catalog.count(*)::INTEGER INTO v_cnt FROM public.instadm_audit_logs
   WHERE workspace_id = current_setting('test.p10s_ws_b')::UUID;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'Spoofed user_metadata must read 0 cross-tenant audit rows, got %', v_cnt; END IF;
END;
$$;
RESET ROLE;

SELECT 'instadm_phase10_security_rls_passed' AS result;

ROLLBACK;
