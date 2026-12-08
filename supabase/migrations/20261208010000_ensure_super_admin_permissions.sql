-- =============================================================================
-- BIOLIO V1.0 — SUPER ADMIN PERMISSION MATRIX RECONCILIATION
-- File: supabase/migrations/20261208010000_ensure_super_admin_permissions.sql
--
-- Purpose:
--   Ensures all permission IDs referenced by the Admin Console, Admin APIs,
--   and Admin RPCs (including workspaces.suspend, users.suspend, users.reactivate,
--   audit.read, system.health.read, queues.read, webhooks.read, and billing.refund)
--   exist in public.admin_permission_definitions and are granted cleanly to
--   the single super_admin role in public.admin_role_permissions.
-- =============================================================================

BEGIN;

INSERT INTO public.admin_permission_definitions (id, category, description, is_high_risk)
VALUES
  ('admin.dashboard.read',  'admin',       'Access internal administration control center', false),
  ('workspaces.read',       'workspaces',  'View workspaces, members, handles, and entitlements', false),
  ('workspaces.suspend',    'workspaces',  'Suspend or reactivate creator workspaces', true),
  ('workspaces.write',      'workspaces',  'Suspend, reactivate, or override workspace entitlements', true),
  ('users.read',            'users',       'View user profiles and account metadata', false),
  ('users.suspend',         'users',       'Suspend creator user accounts', true),
  ('users.reactivate',      'users',       'Reactivate suspended creator user accounts', true),
  ('bio.moderate',          'moderation',  'Moderate public Bio profiles and visibility state', true),
  ('moderation.manage',     'moderation',  'Manage moderation queues and policy violations', true),
  ('flags.manage',          'operations',  'Toggle global feature flags and operational killswitches', true),
  ('settings.manage',       'platform',    'Manage system configuration and platform settings', true),
  ('system.health.read',    'operations',  'View system health diagnostics and queue summaries', false),
  ('queues.read',           'operations',  'View background job queue counts', false),
  ('webhooks.read',         'operations',  'View provider webhook processing counts', false),
  ('audit.read',            'audit',       'Inspect administrator audit and security logs', false),
  ('audit_logs.read',       'audit',       'Inspect immutable administrative audit logs', false),
  ('billing.read',          'billing',     'View payments, subscriptions, and refund records', false),
  ('billing.refund',        'billing',     'Initiate and reconcile provider payment refunds', true),
  ('promotions.manage',     'billing',     'Create, pause, or archive promotional coupon campaigns', true),
  ('coupons.manage',        'billing',     'Manage promotional coupons and discount rules', true),
  ('admin_team.manage',     'admin',       'Inspect single-admin identity configuration', true)
ON CONFLICT (id) DO NOTHING;

-- In single-admin mode, super_admin holds every defined administrative permission cleanly.
INSERT INTO public.admin_role_permissions (role_id, permission_id)
SELECT 'super_admin', id
  FROM public.admin_permission_definitions
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
