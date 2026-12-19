-- =============================================================================
-- BIOLIO INSTADM PHASE 9 (STAGE 9.10 FIX) — DEFENSE-IN-DEPTH RLS ACROSS ALL
-- private_integrations TABLES
-- File: supabase/migrations/20261218110100_instadm_phase9_force_rls_private_tables.sql
--
-- Forward-only hardening ensuring every table inside private_integrations
-- (including Phase 1/4 instagram_credentials) enables + forces RLS, revokes all
-- client role privileges, and denies anon/authenticated explicitly.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_tbl RECORD;
BEGIN
  FOR v_tbl IN
    SELECT c.relname
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'private_integrations'
       AND c.relkind = 'r'
  LOOP
    EXECUTE pg_catalog.format('ALTER TABLE private_integrations.%I ENABLE ROW LEVEL SECURITY;', v_tbl.relname);
    EXECUTE pg_catalog.format('ALTER TABLE private_integrations.%I FORCE ROW LEVEL SECURITY;', v_tbl.relname);
    EXECUTE pg_catalog.format('REVOKE ALL PRIVILEGES ON TABLE private_integrations.%I FROM PUBLIC, anon, authenticated;', v_tbl.relname);
    EXECUTE pg_catalog.format('GRANT ALL PRIVILEGES ON TABLE private_integrations.%I TO service_role;', v_tbl.relname);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS deny_all_client_access ON private_integrations.%I;', v_tbl.relname);
    EXECUTE pg_catalog.format(
      'CREATE POLICY deny_all_client_access ON private_integrations.%I FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);',
      v_tbl.relname
    );
  END LOOP;
END;
$$;

COMMIT;
