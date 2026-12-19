-- =============================================================================
-- BIOLIO INSTADM PHASE 10.3 — RESTRICT instadm_audit_logs RLS TO audit.read
-- File: supabase/migrations/20261219010000_instadm_phase10_audit_logs_rls.sql
--
-- Forward-only migration aligning PostgreSQL RLS on public.instadm_audit_logs
-- strictly with INSTADM_PERMISSION_MATRIX (`audit.read` is owner/admin only;
-- editor/Member, revoked members, and suspended/closed workspaces are denied).
-- =============================================================================

BEGIN;

ALTER TABLE public.instadm_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instadm_audit_logs FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.instadm_audit_logs FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.instadm_audit_logs FROM authenticated;
GRANT SELECT ON TABLE public.instadm_audit_logs TO authenticated;

DROP POLICY IF EXISTS "members_or_admin_read_instadm_audit_logs" ON public.instadm_audit_logs;
CREATE POLICY "members_or_admin_read_instadm_audit_logs"
  ON public.instadm_audit_logs
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
        FROM public.workspace_members wm
        JOIN public.workspaces w
          ON w.id = wm.workspace_id
       WHERE wm.workspace_id = instadm_audit_logs.workspace_id
         AND wm.user_id = (SELECT auth.uid())
         AND wm.status = 'active'
         AND wm.role IN ('owner', 'admin')
         AND w.status IN ('active', 'past_due')
    )
    OR public.has_admin_permission('audit.read')
    OR public.has_admin_permission('automation.read')
  );

COMMIT;
