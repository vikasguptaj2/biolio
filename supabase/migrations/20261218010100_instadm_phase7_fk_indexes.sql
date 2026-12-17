-- =============================================================================
-- BIOLIO INSTADM PHASE 7 — NON-PARTIAL COVERING FK INDEXES (FORWARD-ONLY FIX)
-- File: supabase/migrations/20261218010100_instadm_phase7_fk_indexes.sql
--
-- Ensures every foreign key constraint across all Phase 7 touched public and
-- private_integrations tables has a non-partial covering B-tree index matching
-- the exact FK column tuple order (e.g. instadm_deliveries(contact_id, workspace_id))
-- so cascade/restrict scans and SQL verification never perform sequential scans.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_fk RECORD;
  v_cols TEXT;
  v_idx_name TEXT;
BEGIN
  FOR v_fk IN
    SELECT
      con.conname,
      con.conrelid,
      con.conkey,
      n.nspname AS schema_name,
      cls.relname AS table_name
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class cls ON cls.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = cls.relnamespace
    WHERE con.contype = 'f'
      AND (
        (n.nspname = 'public' AND cls.relname IN (
          'instadm_deliveries',
          'instadm_delivery_actions',
          'instadm_rule_version_links',
          'instadm_link_clicks'
        ))
        OR (n.nspname = 'private_integrations' AND cls.relname IN (
          'instadm_outbound_queue',
          'instadm_send_attempts',
          'instadm_rate_windows',
          'instadm_operator_recovery_audit'
        ))
      )
      AND NOT EXISTS (
        SELECT 1
          FROM pg_catalog.pg_index ix
         WHERE ix.indrelid = con.conrelid
           AND ix.indisvalid
           AND ix.indpred IS NULL
           AND ix.indnkeyatts >= pg_catalog.array_length(con.conkey, 1)
           AND (ix.indkey::int2[])[0:pg_catalog.array_length(con.conkey, 1) - 1] = con.conkey::int2[]
      )
    ORDER BY n.nspname, cls.relname, con.conname
  LOOP
    SELECT pg_catalog.string_agg(pg_catalog.quote_ident(att.attname), ', ' ORDER BY k.ord)
      INTO v_cols
      FROM pg_catalog.unnest(v_fk.conkey) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_catalog.pg_attribute att
        ON att.attrelid = v_fk.conrelid
       AND att.attnum = k.attnum;

    v_idx_name := pg_catalog.left('idx_fk_' || v_fk.conname, 56) || '_' || pg_catalog.substr(pg_catalog.md5(v_fk.conname), 1, 6);

    EXECUTE pg_catalog.format(
      'CREATE INDEX IF NOT EXISTS %I ON %I.%I (%s);',
      v_idx_name,
      v_fk.schema_name,
      v_fk.table_name,
      v_cols
    );
  END LOOP;
END;
$$;

COMMIT;
