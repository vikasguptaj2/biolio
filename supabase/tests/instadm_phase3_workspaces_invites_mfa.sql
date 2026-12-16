-- =============================================================================
-- BIOLIO INSTADM PHASE 3 — WORKSPACES, TEAM INVITATIONS, RBAC & MFA SQL TEST
-- File: supabase/tests/instadm_phase3_workspaces_invites_mfa.sql
--
-- Safe transactional test: wraps all mutations in BEGIN ... ROLLBACK.
-- =============================================================================

BEGIN;

SELECT set_config('biolio.i3.run_id', replace(gen_random_uuid()::text, '-', ''), true);
SELECT set_config('biolio.i3.owner_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i3.invitee_b', gen_random_uuid()::text, true);
SELECT set_config('biolio.i3.invitee_c', gen_random_uuid()::text, true);
SELECT set_config('biolio.i3.admin_u', gen_random_uuid()::text, true);
SELECT set_config('biolio.i3.bio_ws_a', '', true);
SELECT set_config('biolio.i3.team_ws', '', true);
SELECT set_config('biolio.i3.inv_id', '', true);

-- =============================================================================
-- 1. SEED USERS & VERIFY FEATURE FLAGS & CONSTRAINTS
-- =============================================================================
DO $seed$
DECLARE
  v_run_id TEXT := current_setting('biolio.i3.run_id');
  v_owner_a UUID := current_setting('biolio.i3.owner_a')::uuid;
  v_invitee_b UUID := current_setting('biolio.i3.invitee_b')::uuid;
  v_invitee_c UUID := current_setting('biolio.i3.invitee_c')::uuid;
  v_admin_u UUID := current_setting('biolio.i3.admin_u')::uuid;
  v_bio_res JSONB;
  v_bio_ws UUID;
  v_sandbox_flag BOOLEAN;
  v_kill_flag BOOLEAN;
  v_live_flag BOOLEAN;
BEGIN
  SELECT is_enabled INTO v_sandbox_flag FROM public.feature_flags WHERE key = 'feature.instadm_sandbox_enabled';
  SELECT is_enabled INTO v_kill_flag FROM public.feature_flags WHERE key = 'killswitch.instadm_global';
  SELECT is_enabled INTO v_live_flag FROM public.feature_flags WHERE key = 'feature.instagram_automation_enabled';

  IF COALESCE(v_sandbox_flag, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'feature.instadm_sandbox_enabled must default to TRUE after Phase 3 migration';
  END IF;
  IF COALESCE(v_kill_flag, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'killswitch.instadm_global must default to FALSE after Phase 3 migration';
  END IF;
  IF COALESCE(v_live_flag, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'feature.instagram_automation_enabled must stay FALSE in Phase 3';
  END IF;

  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'i3-a-' || v_run_id || '@test.invalid', 'x', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now()),
    (v_invitee_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'i3-b-' || v_run_id || '@test.invalid', 'x', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now()),
    (v_invitee_c, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'i3-c-' || v_run_id || '@test.invalid', 'x', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now()),
    (v_admin_u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'i3-adm-' || v_run_id || '@test.invalid', 'x', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now());

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES
    (v_owner_a, 'i3-a-' || v_run_id || '@test.invalid', 'Creator A', 'active'),
    (v_invitee_b, 'i3-b-' || v_run_id || '@test.invalid', 'Collaborator B', 'active'),
    (v_invitee_c, 'i3-c-' || v_run_id || '@test.invalid', 'Collaborator C', 'active'),
    (v_admin_u, 'i3-adm-' || v_run_id || '@test.invalid', 'Ops Admin', 'active')
  ON CONFLICT (id) DO NOTHING;

  -- Provision personal Bio workspace for Creator A and verify primary_bio_workspace_id
  IF NOT has_function_privilege(
    'authenticated',
    'public.provision_workspace_and_claim_handle(text,text,text,text[])',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'authenticated role must retain EXECUTE on provision_workspace_and_claim_handle';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_a, 'role', 'authenticated')::text, true);

  v_bio_res := public.provision_workspace_and_claim_handle(
    'i3a_' || left(v_run_id, 16),
    'Creator A Bio',
    'Creator / Influencer',
    ARRAY['bio']::text[]
  );

  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

  IF COALESCE((v_bio_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Bio onboarding failed for owner_a: %', v_bio_res;
  END IF;
  v_bio_ws := (v_bio_res->>'workspace_id')::uuid;
  PERFORM set_config('biolio.i3.bio_ws_a', v_bio_ws::text, true);

  IF (SELECT primary_bio_workspace_id FROM public.user_profiles WHERE id = v_owner_a) IS DISTINCT FROM v_bio_ws THEN
    RAISE EXCEPTION 'provision_workspace_and_claim_handle did not set primary_bio_workspace_id';
  END IF;
END;
$seed$;

-- =============================================================================
-- 2. INSTADM WORKSPACE CREATION, PERSONAL PROTECTION & INVITATION LIFECYCLE
-- =============================================================================
DO $ws_and_invites$
DECLARE
  v_run_id TEXT := current_setting('biolio.i3.run_id');
  v_owner_a UUID := current_setting('biolio.i3.owner_a')::uuid;
  v_invitee_b UUID := current_setting('biolio.i3.invitee_b')::uuid;
  v_invitee_c UUID := current_setting('biolio.i3.invitee_c')::uuid;
  v_bio_ws UUID := current_setting('biolio.i3.bio_ws_a')::uuid;
  v_team_ws UUID;
  v_res JSONB;
  v_inv_id UUID;
  v_inv2_id UUID;
  v_hash1 TEXT := encode(pg_catalog.sha256(('raw-token-1-' || v_run_id)::bytea), 'hex');
  v_hash2 TEXT := encode(pg_catalog.sha256(('raw-token-2-' || v_run_id)::bytea), 'hex');
  v_hash_exp TEXT := encode(pg_catalog.sha256(('raw-token-exp-' || v_run_id)::bytea), 'hex');
  v_hash_c TEXT := encode(pg_catalog.sha256(('raw-token-c-' || v_run_id)::bytea), 'hex');
  v_inv_res JSONB;
  v_dup_hash TEXT := encode(pg_catalog.sha256(('dup-' || v_run_id)::bytea), 'hex');
  v_own_hash TEXT := encode(pg_catalog.sha256(('own-' || v_run_id)::bytea), 'hex');
BEGIN
  -- 2a. 81-char name must fail
  v_res := public.instadm_create_workspace(v_owner_a, repeat('x', 81), 'Brand / E-commerce');
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION '81-char workspace name should be rejected: %', v_res;
  END IF;

  -- 2b. Create valid InstaDM team workspace (must NOT overwrite primary_bio_workspace_id or create bio_profiles)
  v_res := public.instadm_create_workspace(v_owner_a, repeat('A', 80), 'Brand / E-commerce');
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION '80-char workspace creation failed: %', v_res;
  END IF;
  v_team_ws := (v_res->'workspace'->>'id')::uuid;
  PERFORM set_config('biolio.i3.team_ws', v_team_ws::text, true);

  IF (SELECT primary_bio_workspace_id FROM public.user_profiles WHERE id = v_owner_a) IS DISTINCT FROM v_bio_ws THEN
    RAISE EXCEPTION 'instadm_create_workspace must not overwrite primary_bio_workspace_id';
  END IF;
  IF EXISTS (SELECT 1 FROM public.bio_profiles WHERE workspace_id = v_team_ws) THEN
    RAISE EXCEPTION 'Team workspace must not create an unsolicited bio_profiles row';
  END IF;

  -- 2c. Personal Bio workspace cannot be deleted via instadm_close_team_workspace
  v_res := public.instadm_close_team_workspace(v_bio_ws, v_owner_a);
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE OR (v_res->>'code') <> 'BIO_WORKSPACE_CLOSURE_REQUIRED' THEN
    RAISE EXCEPTION 'Personal bio workspace must stay protected from instadm_close_team_workspace: %', v_res;
  END IF;

  -- 2d. Create invitation for B -> role admin
  v_res := public.instadm_create_workspace_invitation(
    v_team_ws,
    v_owner_a,
    'i3-b-' || v_run_id || '@test.invalid',
    'admin',
    v_hash1,
    now() + interval '7 days'
  );
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Invitation creation failed: %', v_res;
  END IF;
  v_inv_id := (v_res->'invitation'->>'id')::uuid;
  PERFORM set_config('biolio.i3.inv_id', v_inv_id::text, true);

  -- Duplicate pending invite for same email must reject 409 INVITATION_ALREADY_PENDING
  v_res := public.instadm_create_workspace_invitation(
    v_team_ws,
    v_owner_a,
    'I3-B-' || v_run_id || '@test.invalid',
    'editor',
    v_dup_hash,
    now() + interval '7 days'
  );
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE OR (v_res->>'code') <> 'INVITATION_ALREADY_PENDING' THEN
    RAISE EXCEPTION 'Duplicate open invitation should reject INVITATION_ALREADY_PENDING: %', v_res;
  END IF;

  -- Inviting as owner must reject
  v_res := public.instadm_create_workspace_invitation(
    v_team_ws,
    v_owner_a,
    'someone-' || v_run_id || '@test.invalid',
    'owner',
    v_own_hash,
    now() + interval '7 days'
  );
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'Owner invitation role must be rejected: %', v_res;
  END IF;

  -- Resend rotates hash1 -> hash2; hash1 must fail afterwards
  v_res := public.instadm_resend_workspace_invitation(v_inv_id, v_owner_a, v_hash2, now() + interval '7 days');
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Resend failed: %', v_res;
  END IF;
  v_res := public.instadm_accept_workspace_invitation(v_hash1, v_invitee_b, 'i3-b-' || v_run_id || '@test.invalid');
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE OR (v_res->>'code') <> 'TOKEN_INVALID' THEN
    RAISE EXCEPTION 'Old rotated token hash must fail with TOKEN_INVALID: %', v_res;
  END IF;

  -- Email mismatch must reject cleanly (without consuming invite)
  v_res := public.instadm_accept_workspace_invitation(v_hash2, v_invitee_c, 'i3-c-' || v_run_id || '@test.invalid');
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE OR (v_res->>'code') <> 'INVITATION_EMAIL_MISMATCH' THEN
    RAISE EXCEPTION 'Email mismatch must reject cleanly with INVITATION_EMAIL_MISMATCH: %', v_res;
  END IF;

  -- Valid acceptance by B succeeds and Replay fails with INVITATION_ALREADY_ACCEPTED
  v_res := public.instadm_accept_workspace_invitation(v_hash2, v_invitee_b, 'i3-b-' || v_run_id || '@test.invalid');
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE OR (v_res->'workspace'->>'role') <> 'admin' THEN
    RAISE EXCEPTION 'Expected invitation acceptance for B as admin, got: %', v_res;
  END IF;
  v_res := public.instadm_accept_workspace_invitation(v_hash2, v_invitee_b, 'i3-b-' || v_run_id || '@test.invalid');
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE OR (v_res->>'code') <> 'INVITATION_ALREADY_ACCEPTED' THEN
    RAISE EXCEPTION 'Re-accepting consumed invitation must fail: %', v_res;
  END IF;

  -- Invited InstaDM-only collaborator B can STILL claim their 1 personal BioLink workspace!
  PERFORM set_config('request.jwt.claim.sub', v_invitee_b::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_invitee_b, 'role', 'authenticated')::text, true);

  v_res := public.provision_workspace_and_claim_handle(
    'i3b_' || left(v_run_id, 16),
    'Collab B Bio',
    'Photographer / Artist',
    ARRAY['bio']::text[]
  );

  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Team-invited member must still be allowed to onboard 1 personal Bio workspace: %', v_res;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.workspace_members WHERE workspace_id = v_team_ws AND user_id = v_invitee_b AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Bio onboarding must preserve team workspace membership for B';
  END IF;

  -- Expired invite & revoked invite checks
  v_res := public.instadm_create_workspace_invitation(v_team_ws, v_owner_a, 'exp-' || v_run_id || '@test.invalid', 'editor', v_hash_exp, now() + interval '1 hour');
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Failed creating expiry-test invitation: %', v_res;
  END IF;
  UPDATE public.instadm_workspace_invitations
     SET expires_at = now() - interval '1 minute'
   WHERE token_hash = v_hash_exp;
  v_res := public.instadm_accept_workspace_invitation(v_hash_exp, v_invitee_c, 'exp-' || v_run_id || '@test.invalid');
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE OR (v_res->>'code') <> 'INVITATION_EXPIRED' THEN
    RAISE EXCEPTION 'Expired invite must fail: %', v_res;
  END IF;

  v_res := public.instadm_create_workspace_invitation(v_team_ws, v_owner_a, 'i3-c-' || v_run_id || '@test.invalid', 'editor', v_hash_c, now() + interval '7 days');
  v_inv2_id := (v_res->'invitation'->>'id')::uuid;
  v_res := public.instadm_revoke_workspace_invitation(v_inv2_id, v_owner_a);
  v_res := public.instadm_accept_workspace_invitation(v_hash_c, v_invitee_c, 'i3-c-' || v_run_id || '@test.invalid');
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE OR (v_res->>'code') <> 'INVITATION_REVOKED' THEN
    RAISE EXCEPTION 'Revoked invite must fail: %', v_res;
  END IF;
END;
$ws_and_invites$;

-- =============================================================================
-- 3. LAST-OWNER PROTECTION, OWNERSHIP TRANSFER, MFA & ADMIN INSTADM PAUSE
-- =============================================================================
DO $rbac_mfa_admin$
DECLARE
  v_owner_a UUID := current_setting('biolio.i3.owner_a')::uuid;
  v_invitee_b UUID := current_setting('biolio.i3.invitee_b')::uuid;
  v_admin_u UUID := current_setting('biolio.i3.admin_u')::uuid;
  v_team_ws UUID := current_setting('biolio.i3.team_ws')::uuid;
  v_res JSONB;
  v_bool BOOLEAN;
  v_active_admin_user UUID;
  v_active_admin_role TEXT;
  v_codes TEXT[] := ARRAY[
    encode(pg_catalog.sha256(('c1')::bytea), 'hex'),
    encode(pg_catalog.sha256(('c2')::bytea), 'hex'),
    encode(pg_catalog.sha256(('c3')::bytea), 'hex')
  ];
  v_new_codes TEXT[] := ARRAY[
    encode(pg_catalog.sha256(('n1')::bytea), 'hex'),
    encode(pg_catalog.sha256(('n2')::bytea), 'hex')
  ];
  v_totp_replay_hash TEXT := encode(pg_catalog.sha256(('totp-replay')::bytea), 'hex');
BEGIN
  -- Owner A cannot demote self or leave while sole owner
  v_res := public.instadm_change_member_role(v_team_ws, v_owner_a, v_owner_a, 'admin');
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE OR (v_res->>'code') <> 'LAST_OWNER' THEN
    RAISE EXCEPTION 'Sole owner self-demotion must fail with LAST_OWNER: %', v_res;
  END IF;
  v_res := public.instadm_remove_workspace_member(v_team_ws, v_owner_a, v_owner_a);
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE OR (v_res->>'code') <> 'LAST_OWNER' THEN
    RAISE EXCEPTION 'Sole owner leaving must fail with LAST_OWNER: %', v_res;
  END IF;

  -- Admin B cannot demote Owner A or close team workspace
  v_res := public.instadm_change_member_role(v_team_ws, v_invitee_b, v_owner_a, 'editor');
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'Admin must not be able to change owner role: %', v_res;
  END IF;

  -- Ownership transfer from A -> B updates owner_id cleanly & promotes B to owner
  v_res := public.instadm_transfer_workspace_ownership(v_team_ws, v_owner_a, v_invitee_b);
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Ownership transfer failed: %', v_res;
  END IF;
  IF (SELECT owner_id FROM public.workspaces WHERE id = v_team_ws) IS DISTINCT FROM v_invitee_b THEN
    RAISE EXCEPTION 'workspaces.owner_id was not updated on transfer';
  END IF;

  -- Now A can safely leave while B remains active owner
  v_res := public.instadm_remove_workspace_member(v_team_ws, v_owner_a, v_owner_a);
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Former owner should be able to leave after transfer: %', v_res;
  END IF;

  -- MFA recovery codes single-use, regeneration, disable, and TOTP replay guard
  v_res := public.instadm_activate_mfa(v_owner_a, v_codes);
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'instadm_activate_mfa failed: %', v_res;
  END IF;
  v_res := public.instadm_get_creator_security(v_owner_a);
  IF COALESCE((v_res->>'remaining_recovery_codes')::integer, 0) <> 3 OR COALESCE((v_res->>'mfa_enabled')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unexpected security summary: %', v_res;
  END IF;

  v_bool := public.instadm_consume_recovery_code(v_owner_a, v_codes[1]);
  IF v_bool IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected first recovery code consume success';
  END IF;
  v_res := public.instadm_get_creator_security(v_owner_a);
  IF COALESCE((v_res->>'remaining_recovery_codes')::integer, -1) <> 2 THEN
    RAISE EXCEPTION 'Expected 2 remaining recovery codes after 1 consumption, got: %', v_res;
  END IF;
  v_bool := public.instadm_consume_recovery_code(v_owner_a, v_codes[1]);
  IF v_bool IS NOT FALSE THEN
    RAISE EXCEPTION 'Replayed recovery code must be rejected';
  END IF;

  v_res := public.instadm_regenerate_recovery_codes(v_owner_a, v_new_codes);
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Recovery code regeneration failed: %', v_res;
  END IF;
  v_bool := public.instadm_consume_recovery_code(v_owner_a, v_codes[2]);
  IF v_bool IS NOT FALSE THEN
    RAISE EXCEPTION 'Old unused recovery code must be invalidated after regeneration';
  END IF;
  v_bool := public.instadm_disable_mfa(v_owner_a);
  IF v_bool IS NOT TRUE THEN
    RAISE EXCEPTION 'instadm_disable_mfa failed';
  END IF;

  IF public.instadm_consume_mfa_code(v_owner_a, v_totp_replay_hash, 120) IS NOT TRUE THEN
    RAISE EXCEPTION 'First TOTP code usage must succeed';
  END IF;
  IF public.instadm_consume_mfa_code(v_owner_a, v_totp_replay_hash, 120) IS NOT FALSE THEN
    RAISE EXCEPTION 'Replayed TOTP code inside TTL window must be rejected';
  END IF;

  -- Admin workspace InstaDM operational pause must reject non-admins and isolate InstaDM cleanly for super_admin
  BEGIN
    PERFORM public.admin_set_workspace_instadm_pause(
      v_owner_a,
      'super_admin',
      v_team_ws,
      true,
      'Unauthorized pause attempt must fail'
    );
    RAISE EXCEPTION 'Non-admin actor must be rejected from admin_set_workspace_instadm_pause';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;

  SELECT user_id, role_id INTO v_active_admin_user, v_active_admin_role
    FROM public.admin_user_roles
   WHERE is_active = true AND revoked_at IS NULL
   LIMIT 1;

  IF v_active_admin_user IS NULL THEN
    PERFORM public.admin_bootstrap_super_admin(v_admin_u);
    v_active_admin_user := v_admin_u;
    v_active_admin_role := 'super_admin';
  END IF;

  INSERT INTO public.admin_role_permissions (role_id, permission_id)
  SELECT v_active_admin_role, 'workspaces.suspend'
   WHERE EXISTS (SELECT 1 FROM public.admin_permission_definitions WHERE id = 'workspaces.suspend')
  ON CONFLICT (role_id, permission_id) DO NOTHING;

  v_res := public.admin_set_workspace_instadm_pause(
    v_active_admin_user,
    v_active_admin_role,
    v_team_ws,
    true,
    'Compliance pause during audit verification'
  );
  IF COALESCE((v_res->>'instadm_paused')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'admin_set_workspace_instadm_pause failed: %', v_res;
  END IF;
  IF (SELECT status FROM public.workspaces WHERE id = v_team_ws) <> 'active' THEN
    RAISE EXCEPTION 'Pausing InstaDM must not alter workspace Bio status';
  END IF;
END;
$rbac_mfa_admin$;

SELECT 'instadm_phase3_workspaces_invites_mfa_passed' AS result;

ROLLBACK;
