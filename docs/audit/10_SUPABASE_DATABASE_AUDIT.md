# 10 — Complete Supabase Database & Schema Audit (§8)

- **Verified Project Identity (`supabase_mcp`):** Ref `ainjrwbmsndsypbblqqo`, Name `linksy`, Org `tsvieefitcgnhwistbmq`, Region `ap-northeast-2`, Status `ACTIVE_HEALTHY`, Engine **PostgreSQL `17` (`17.11.0.003`)**.
- *(Note: Secondary `supabase` MCP returned `Unauthorized`; all DB checks ran via authorized `supabase_mcp`.)*

---

## 1. Live Database Schema & Row Inventory (62 Base Tables + 1 View)

Verified via read-only SQL `information_schema.tables` + `query_to_xml` exact row counts:

| Schema | Domain | Tables & Live Exact Row Counts |
| :--- | :--- | :--- |
| **`public`** | Identity & Workspaces | `user_profiles` (`3`), `workspaces` (`2`), `workspace_members` (`2`), `workspace_entitlements` (`2`), `reserved_handles` (`49`), `handle_history` (`0`), `data_requests` (`0`), `rate_limits` (`3`) |
| **`public`** | Bio v6 Studio & Site | `bio_profiles` (`2`), `bio_published_versions` (`0`), `bio_publication_requests` (`0`), `bio_templates` (`8`: `3` active, `5` inactive), `bio_links` (`0`), `bio_gallery_items` (`0`), `bio_blog_posts` (`0`), `bio_collaborations` (`0`), `bio_contact_submissions` (`0`), `media_assets` (`2`), `media_upload_intents` (`0`), View `public_published_bios` (`read-only`) |
| **`public`** | Analytics | `analytics_events` (`8`), `analytics_daily_aggregates` (`0`) |
| **`public`** | Billing & Promotions | `billing_plans` (`8`), `subscriptions` (`0`), `checkout_sessions` (`0`), `payments` (`0`), `refund_events` (`0`), `provider_events` (`0`), `promotions` (`0`), `coupon_code_batches` (`0`), `coupon_codes` (`0`), `coupon_redemptions` (`0`) |
| **`public`** | Enterprise Admin | `admin_role_definitions` (`7`), `admin_permission_definitions` (`34`), `admin_role_permissions` (`66`), `admin_user_roles` (`0`), `admin_sessions` (`3`), `admin_login_attempts` (`4`), `admin_mfa_factors` (`0`), `admin_audit_logs` (`4`), `security_events` (`0`), `feature_flags` (`0`), `platform_settings` (`4`), `moderation_cases` (`0`), `moderation_appeals` (`0`), `support_tickets` (`0`), `support_messages` (`0`) |
| **`public`** | Frozen IG Automation | `instagram_connections` (`0`), `instagram_webhook_events` (`0`), `automation_rules` (`0`), `automation_message_templates` (`0`), `automation_executions` (`0`), `automation_attempts` (`0`), `instagram_accounts` (`1` legacy), `legacy_automation_rules_v0` (`1`), `dm_logs` (`1` legacy) |
| **`public`** | Legacy v0 Link-in-Bio | `creator_pages` (`7`), `page_tabs` (`21`), `page_blocks` (`37`), `page_events` (`0`), `contact_messages` (`0`) |
| **`private_integrations`** | Secret Tokens & Worker Queue | `instagram_credentials` (`0`), `job_queue` (`0`) |

- **Edge Functions:** `creator-api` (`5e3d3816-4a6f-456c-982a-435f1c71c6d0`, `ACTIVE`, `verify_jwt: false`) (`P0-04`).
- **Extensions Installed:** `citext` (`public`), `uuid-ossp`, `pgcrypto`, `pg_stat_statements` (`extensions`), `supabase_vault` (`vault`), `plpgsql`.

---

## 2. Migration Drift & Seed Consistency Audit (§8.2)

- **Applied remotely (`32` entries in `supabase_migrations.schema_migrations`):** `20261015142820` (`link_bio_core`), `20261015142901` (`explicit_deny_policies`), `000`–`007`, `017`–`019`, `phase_1_bio_atomic_studio` (`020`), `v6_billing_lifecycle` (`021`) .. `v6_workspace_signup_policy` (`029`), `curated_creator_templates` (`20261123182511`), `creator_onboarding` (`032`) .. `preserve_portfolio_item_visibility` (`038`).
- **Local `supabase/migrations/` (`39` files):** `000`–`029`, `031`–`038`, `20261123182252_curated_creator_templates.sql`.
- **Confirmed Drift Defects (`P1-04` & `P1-03`):**
  1. **`008`–`016` Unrecorded in Remote History:** Local migrations `008` through `016` do not exist in `schema_migrations`, though objects from `012`/`016` exist live (out-of-band push/execution). Running `supabase db push` on a clean environment vs live would diverge!
  2. **Post-Execution Edit of `006_v6_seeds_and_bootstrap.sql`:** Local `006` defines USD prices, 17 templates, `ops_admin`, `'Creator'` display name, and **6 `feature_flags` rows** — whereas live DB ran an earlier/rewritten seed leaving INR prices, `8` templates (`3` active), updated role IDs (`platform_admin`, `ops_engineer`, etc.), **`0` `feature_flags` rows** (`P1-03`), and **duplicate `free` + `free_default` plans** (`P0-03`).
  3. **Sequence Gap & Timestamp Mismatch:** Local skips `030`; local `20261123182252_curated_creator_templates.sql` conflicts with remote timestamp `20261123182511`.
  4. **TypeScript Types Drift (`P2-07`):** Both `src/types/database.types.ts` and `types/database.types.ts` exist locally and are bypassed by `as never`/`as any` casts across route handlers.

---

## 3. Live Supabase Advisors (`get_advisors` Results)

| Advisor Type | Level & Rule | Count | Key Specifics |
| :--- | :--- | :--- | :--- |
| **Security** | `WARN`: `auth_leaked_password_protection` | `1` | HIBP leaked password protection DISABLED (`P1-12`) |
| **Security** | `WARN`: `extension_in_public` | `1` | `citext` installed in `public` (`P1-12`) |
| **Security** | `WARN`: `anon_security_definer_function_executable` | `4` | `check_creator_handle`, `public_get_bio`, `public_list_bio_handles`, `public_list_bio_pages` (Intentional public RPCs; verified schema/read safety) |
| **Security** | `WARN`: `authenticated_security_definer_function_executable` | `10` | `can_edit_workspace`, `has_admin_permission`, `is_active_workspace_member`, `is_module_unlocked`, `provision_bio_workspace`, `provision_workspace_and_claim_handle` + 4 public RPCs |
| **Security** | `INFO`: `rls_enabled_no_policy` | `8` | Intentional deny-all for client roles (`private_integrations.*`, `admin_*`, `bio_publication_requests`, `handle_history`, `media_upload_intents`) |
| **Performance** | `WARN`: `auth_rls_initplan` | `14` | Uncached `auth.uid()`/`current_setting()` per-row in `instagram_accounts`, `legacy_automation_rules_v0`, `dm_logs`, and `user_profiles` (`P1-12`) |
| **Performance** | `WARN`: `multiple_permissive_policies` | `3` | Overlapping `SELECT`/`UPDATE` policies on `user_profiles`, `reserved_handles` (`P1-12`) |
| **Performance** | `WARN`: `duplicate_index` | `1` | `public.analytics_events`: `{idx_analytics_events_workspace_created, idx_analytics_events_workspace_time}` (`P1-12`) |
| **Performance** | `INFO`: `unindexed_foreign_keys` | `66` | 66 FK columns lack covering indexes (`analytics_events_bio_profile_id_fkey`, `bio_profiles_template_id_fkey`, etc.) |
| **Health** | `lints` | `0` | Zero active health lints reported |

---

## 4. Schema Integrity & SQL Function Bugs

- **`P1-06` `admin_get_health_snapshot` (`027:121-125`):** Queries `status = 'failed'` when `private_integrations.job_queue` constraint (`002:773`) allows only `'ready' | 'delayed' | 'leased' | 'completed' | 'dead_letter' | 'paused'`.
- **`P0-03` `project_workspace_entitlements` (`021:44-45,89-93`):** Defaults fallback `free_default` to `v_ig_state := 'starter'` instead of `'locked'`; dual `free` vs `free_default` + snake_case/dot-notation key ambiguity; queued subscriptions lack UI surfacing (`P2-06`).
- **`P2-06` `cancel_bio_prepaid_period` (`021:623-634`):** Inserts creator self-cancellations into `public.admin_audit_logs`.
- **`P0-03` Overloaded RPC Signatures:** Two `reserve_coupon_for_checkout` overloads detected in routine privileges (`4530` / `4534`), risking parameter resolution ambiguity if callers omit trailing optional params.
- **Uninspectable Supabase Project Settings (§8.6):** Exact Auth Redirect URL allowlist, Site URL, SMTP provider, PITR backup schedule, and Auth rate-limit UI settings in Supabase Dashboard are not queryable via SQL `supabase_mcp` (`P2-10` — must be verified directly in Supabase Dashboard).
