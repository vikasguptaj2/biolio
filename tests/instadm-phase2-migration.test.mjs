import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = process.cwd();
const MIGRATION = readFileSync(
  path.join(ROOT, "supabase/migrations/20261216010000_instadm_schema_queues_and_rls.sql"),
  "utf8"
);
const REMEDIATION_MIGRATION = readFileSync(
  path.join(ROOT, "supabase/migrations/20261216020000_instadm_fk_index_remediation.sql"),
  "utf8"
);
const SANDBOX_TRIGGER_MIGRATION = readFileSync(
  path.join(ROOT, "supabase/migrations/20261216030000_instadm_sandbox_trigger_support.sql"),
  "utf8"
);
const NULLIF_FIX_MIGRATION = readFileSync(
  path.join(ROOT, "supabase/migrations/20261216040000_instadm_fix_nullif_in_rpcs.sql"),
  "utf8"
);
const SQL_TEST = readFileSync(
  path.join(ROOT, "supabase/tests/instadm_phase2_rls_and_queues.sql"),
  "utf8"
);

test("Phase 2 forward-only migration enforces RLS, search_path, private queue fences, and paused live IG default", () => {
  // Never enables Instagram automation live flag inside schema migration
  assert.doesNotMatch(MIGRATION, /'feature\.instagram_automation_enabled'[^;]*true/i);
  // Preserves Bio core tables (no drops)
  assert.doesNotMatch(MIGRATION, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(REMEDIATION_MIGRATION, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(SANDBOX_TRIGGER_MIGRATION, /\bDROP\s+TABLE\b/i);
  assert.match(SANDBOX_TRIGGER_MIGRATION, /MODULE_LOCKED: Instagram Automation is locked on your current plan/);
  assert.match(SANDBOX_TRIGGER_MIGRATION, /v_provider_mode = 'sandbox'/);
  assert.match(SANDBOX_TRIGGER_MIGRATION, /REVOKE EXECUTE ON FUNCTION public\.enforce_workspace_resource_quota\(\)\s+FROM PUBLIC, anon, authenticated;/);
  const nullifFixSqlBody = NULLIF_FIX_MIGRATION.replace(/--.*$/gm, "");
  assert.doesNotMatch(nullifFixSqlBody, /pg_catalog\.nullif/i);
  assert.match(nullifFixSqlBody, /NULLIF\(pg_catalog\.current_setting\('request\.jwt\.claim\.role', true\), ''\)/);

  // Remediation migration covers all missing composite & non-partial FK indexes
  for (const idx of [
    "idx_fk_instadm_rule_versions_rule_ws",
    "idx_fk_instadm_tracked_links_rule_ws",
    "idx_fk_instadm_deliveries_rule_ws",
    "idx_fk_instadm_once_per_contact_rule_ws",
    "idx_fk_instadm_invitations_workspace",
  ]) {
    assert.ok(REMEDIATION_MIGRATION.includes(idx), `Missing remediation FK index: ${idx}`);
  }

  // Required multi-account, immutable versioning, queues & security tables exist
  for (const symbol of [
    "CREATE TABLE IF NOT EXISTS public.instadm_rule_versions",
    "CREATE TABLE IF NOT EXISTS public.instadm_workspace_invitations",
    "CREATE TABLE IF NOT EXISTS public.instadm_contacts",
    "CREATE TABLE IF NOT EXISTS public.instadm_tracked_links",
    "CREATE TABLE IF NOT EXISTS public.instadm_inbound_events",
    "CREATE TABLE IF NOT EXISTS public.instadm_deliveries",
    "CREATE TABLE IF NOT EXISTS public.instadm_delivery_actions",
    "CREATE TABLE IF NOT EXISTS public.instadm_once_per_contact",
    "CREATE TABLE IF NOT EXISTS public.instadm_link_clicks",
    "CREATE TABLE IF NOT EXISTS public.instadm_buffer_integrations",
    "CREATE TABLE IF NOT EXISTS public.instadm_media_cache",
    "CREATE TABLE IF NOT EXISTS public.instadm_webhook_status",
    "CREATE TABLE IF NOT EXISTS public.instadm_audit_logs",
    "CREATE TABLE IF NOT EXISTS private_integrations.oauth_nonces",
    "CREATE TABLE IF NOT EXISTS private_integrations.creator_security",
    "CREATE TABLE IF NOT EXISTS private_integrations.mfa_used_codes",
    "CREATE TABLE IF NOT EXISTS private_integrations.buffer_credentials",
    "CREATE TABLE IF NOT EXISTS private_integrations.instadm_worker_leases",
    "CREATE TABLE IF NOT EXISTS private_integrations.instadm_inbound_queue",
    "CREATE TABLE IF NOT EXISTS private_integrations.instadm_outbound_queue",
    "CREATE TABLE IF NOT EXISTS private_integrations.instadm_rate_windows",
  ]) {
    assert.ok(MIGRATION.includes(symbol), `Missing expected DDL: ${symbol}`);
  }

  // All SECURITY DEFINER RPCs lock search_path = '' and qualify schemas
  assert.match(MIGRATION, /SECURITY DEFINER\s+SET search_path = ''/);
  assert.match(MIGRATION, /FOR UPDATE OF q SKIP LOCKED/);
  assert.match(MIGRATION, /q\.fence_token = p_fence_token/);
  assert.match(MIGRATION, /status = 'dead_letter'/);
  assert.match(MIGRATION, /status = 'outcome_unknown'/);

  // SQL suite tests transaction rollback safety and Phase 2 invariants
  assert.match(SQL_TEST, /^BEGIN;/m);
  assert.match(SQL_TEST, /ROLLBACK;\s*$/m);
  assert.match(SQL_TEST, /LEASE_FENCE_LOST/);
  assert.match(SQL_TEST, /ONCE_PER_CONTACT/);
  assert.match(SQL_TEST, /NONCE_ALREADY_CONSUMED/);
  assert.match(SQL_TEST, /OUTCOME_UNKNOWN/);
  assert.match(SQL_TEST, /HOURLY_RATE_LIMIT_REACHED/);
});
