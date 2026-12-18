-- =============================================================================
-- BIOLIO INSTADM PHASE 7.12 — APPEND-ONLY RECOVERY AUDIT CASCADE SAFETY
-- Forward-only migration: keeps private_integrations.instadm_operator_recovery_audit
-- strictly append-only against direct UPDATE/DELETE tampering while allowing
-- PostgreSQL ON DELETE CASCADE cleanup when a parent workspace or delivery is
-- deleted (e.g., DPDP account erasure or isolated test cleanup).
-- =============================================================================

CREATE OR REPLACE FUNCTION private_integrations.prevent_recovery_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (
    NOT EXISTS (
      SELECT 1 FROM public.workspaces w WHERE w.id = OLD.workspace_id
    )
    OR NOT EXISTS (
      SELECT 1 FROM public.instadm_deliveries d
       WHERE d.id = OLD.delivery_id AND d.workspace_id = OLD.workspace_id
    )
  ) THEN
    RETURN OLD;
  END IF;

  RAISE EXCEPTION 'instadm_operator_recovery_audit is append-only.' USING ERRCODE = '42501';
END;
$$;
