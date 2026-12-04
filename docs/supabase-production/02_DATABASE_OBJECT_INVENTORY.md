# 02 — Complete Database Object Inventory (`S01`)

Verified against [src/types/database.types.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/src/types/database.types.ts) and live read-only inspection of `ainjrwbmsndsypbblqqo` (`62` base tables across `public` and `private_integrations`, `1` view, `15` PostgreSQL enums, `63` non-extension functions, and `6` installed extensions).

---

## 1. Stage `S01` Seven-Category Object Classification

| Classification Category | Objects Included | Phase 01 Disposition |
| :--- | :--- | :--- |
| **1. Active Biolio Bio Core** | `bio_profiles`, `bio_published_versions`, `bio_publication_requests`, `bio_templates` (`3` active + `5` inactive), `bio_links`, `bio_gallery_items`, `bio_collaborations`, `bio_blog_posts`, view `current_public_bio_sites` | Retained, indexed, type-synced, `bio_links_url_check` updated for `tel:` |
| **2. Supporting Identity, Media, Inquiries & Analytics** | `user_profiles`, `workspaces`, `workspace_members`, `workspace_entitlements`, `reserved_handles` (`51` rows), `handle_history`, `data_requests`, `rate_limits`, `media_assets`, `media_upload_intents`, `bio_contact_submissions`, `analytics_events`, `analytics_daily_aggregates`, `security_events` | Retained, FK-indexed (`20261204150000`), tightened `INSERT` column grants (`data_requests`), automated purge fixed |
| **3. Deferred Billing & Promotions (`salesPaused: true`)** | `billing_plans` (`free` inactive, `free_default` Starter INR), `subscriptions`, `checkout_sessions`, `payments`, `refund_events`, `provider_events`, `promotions`, `coupon_code_batches`, `coupon_codes`, `coupon_redemptions` | Retained, ambiguous RPC overloads dropped, FK-indexed |
| **4. Paused Instagram Automation (`automationPaused: true`)** | v6: `instagram_connections`, `instagram_webhook_events`, `automation_rules`, `automation_message_templates`, `automation_executions`, `automation_attempts`; v0: `instagram_accounts`, `legacy_automation_rules_v0`, `dm_logs` | Preserved intact; v0 RLS hardened (`TO authenticated` + `(SELECT auth.uid())` + `WITH CHECK`); IG creds isolated in RPCs |
| **5. Single Super Admin & Trust/Moderation** | `admin_role_definitions`, `admin_permission_definitions`, `admin_role_permissions`, `admin_user_roles`, `admin_sessions`, `admin_login_attempts`, `admin_audit_logs`, `feature_flags` (`6` rows), `platform_settings` (`4` rows), `moderation_cases`, `moderation_appeals`, `support_tickets`, `support_messages` | Reconciled (`last_seen_at`, `requires_mfa = false`), single `super_admin` enforced, FK-indexed, workflow columns protected |
| **6. Legacy v0 Link-in-Bio** | `creator_pages`, `page_tabs`, `page_blocks`, `page_events`, `contact_messages` (and legacy `creator-api` Edge Function) | Preserved with RLS pending backup & explicit founder retirement (`P0-04`) |
| **7. Retired / Internal-Only Objects** | `public.admin_mfa_factors` (`deny_all_client_access`), `private_integrations.instagram_credentials`, `private_integrations.job_queue`, retired `billing_plans.id='free'` | Locked behind `deny_all_client_access` / `service_role` RPCs; non-destructive |

---

## 2. Complete Table & View Breakdown (`62` Base Tables + `1` View)

### Identity, Workspaces & Platform Protection (`8` tables)
| Table | Schema | Purpose & Key Columns |
| :--- | :--- | :--- |
| `user_profiles` | `public` | Mirror of `auth.users` (`account_status`, `email`, `full_name`, `avatar_url`, `suspended_reason`, `last_active_at`) |
| `workspaces` | `public` | Creator tenant root (`owner_id`, `slug`, `name`, `creator_role`, `intended_modules`, `status`) |
| `workspace_members` | `public` | Tenant RBAC membership (`workspace_id`, `user_id`, `role`, `status`) |
| `workspace_entitlements` | `public` | Materialized tier quotas (`bio_tier`, `ig_tier`, `bio_state`, `ig_state` default `'locked'`, `automation_monthly_action_quota` default `0`) |
| `reserved_handles` | `public` | Blocked system/brand slugs (`51` live rows including `'content'`, `'inquiries'`) |
| `handle_history` | `public` | Handle change audit and redirect window (`old_handle`, `new_handle`, `redirect_until`) |
| `data_requests` | `public` | DPDP export/erasure request ledger (`requester_email`, `request_type`, `status`, `due_at`, `approved_by`) |
| `rate_limits` | `public` | Sliding-window rate limit buckets (`bucket_key`, `hit_count`, `reset_at`) |

### Biolio Bio Studio, Publishing & Media (`11` tables + `1` view)
| Object | Type | Purpose & Key Columns |
| :--- | :--- | :--- |
| `bio_profiles` | Table | Primary creator site draft & metadata (`handle`, `template_id`, `draft_version`, `published_draft_version`, `is_published`, `current_published_version_id`, `moderation_state`) |
| `bio_published_versions` | Table | Immutable published JSON snapshots + version sequence (`snapshot_payload`, `version_number`, `handle_at_publish`, `published_by`) |
| `bio_publication_requests` | Table | Idempotency ledger for publish/unpublish (`request_id`, `expected_version`, `result`) |
| `bio_templates` | Table | Template catalog (`8` rows remotely: `3` curated active, `5` inactive) |
| `bio_links` | Table | Creator links with opaque redirect token (`opaque_token`, `url` checked for `https://`, `mailto:`, `tel:`) |
| `bio_gallery_items` | Table | Portfolio visual works & video link items (`media_asset_id`, `external_url`, `media_type`, `status`) |
| `bio_collaborations` | Table | Brand collaborations / sponsorships (`brand_name`, `logo_media_id`, `status`) |
| `bio_blog_posts` | Table | Editorial posts (`content_json`, `sanitized_html`, `content_markdown`, `content_text`, `slug`, `status`) |
| `bio_contact_submissions` | Table | Visitor contact inquiries (`request_id`, `sender_name`, `sender_email`, `message`, `rate_limit_key_hmac`, `status`) |
| `media_assets` | Table | Cloudinary asset metadata & lifecycle state (`cloudinary_public_id`, `delivery_type`, `secure_url`, `lifecycle_state`, `uploaded_by`) |
| `media_upload_intents` | Table | Pre-signed Cloudinary upload ticket tracking (`workspace_id`, `actor_id`, `purpose`) |
| `current_public_bio_sites` | View | Read-only SQL view filtering active/published/unmoderated bios (present live and typed in `src/types/database.types.ts` `Views`) |

### Analytics (`2` tables)
| Table | Purpose & Key Columns |
| :--- | :--- |
| `analytics_events` | Retention-bounded event stream (`workspace_id`, `bio_profile_id`, `event_type`, `link_id`, `blog_post_id`, `visitor_daily_hmac`, `retention_expires_at`, `created_at`) |
| `analytics_daily_aggregates` | Pre-aggregated daily metrics (`metric_date`, `workspace_id`, `bio_profile_id`) |

### Billing, Subscriptions, Payments & Promotions (`10` tables)
| Table | Purpose |
| :--- | :--- |
| `billing_plans` | Versioned plan definitions (`id`, `version`, `module`, `tier`, `currency`, `is_active_for_sale`, `entitlements`) |
| `subscriptions` | Workspace subscriptions & prepaid terms (`workspace_id`, `plan_id`, `plan_version`, `module`, `status`, `cancel_at_period_end`) |
| `checkout_sessions` | Idempotent checkout tracking (`workspace_id`, `user_id`, `plan_id`, `coupon_redemption_id`, `status`) |
| `payments` | Captured/failed payment ledger (`provider_payment_id`, `amount_minor`, `refunded_amount_minor`, `receipt_number`, `status`) |
| `refund_events` | Idempotent refund reservations & Razorpay confirmation (`idempotency_key`, `payment_id`, `amount_minor`, `status`) |
| `provider_events` | Webhook deduplication ledger (`provider`, `provider_event_id`, `processing_status`) |
| `promotions` | Coupon campaign rules (`discount_type`, `discount_value`, `scope_type`, `currency`, `is_active`) |
| `coupon_code_batches` | Batch generator metadata |
| `coupon_codes` | Hashed single/multi-use codes (`code_hash`, `reserved_or_redeemed_count`) |
| `coupon_redemptions` | Checkout reservation & confirmation state (`idempotency_key`, `discount_minor`, `final_minor`, `status`) |

### Enterprise Admin, Audit & Operations (`15` tables)
| Table | Purpose & Key Columns |
| :--- | :--- |
| `admin_role_definitions` | Role catalog (`7` rows live; `requires_mfa = false` under single-admin mode) |
| `admin_permission_definitions` | Granular permission catalog (`34` rows live, `is_high_risk` flags) |
| `admin_role_permissions` | Role-to-permission join (`66` rows live) |
| `admin_user_roles` | Active operator assignment (`super_admin` single active constraint, `mfa_enforced = false`) |
| `admin_sessions` | DB-backed session revocation/step-up/binding (`token_hash`, `ip_hash`, `user_agent_hash`, `last_seen_at`, `step_up_at`, `epoch`) |
| `admin_login_attempts` | Rate-limiting & audit log for admin login & step-up attempts |
| `admin_mfa_factors` | Historical MFA table retained non-destructively (unused; locked via `deny_all_client_access`) |
| `admin_audit_logs` | Append-only privileged audit ledger (immutable via trigger `prevent_audit_log_mutation`) |
| `security_events` | Auth failures, rate-limit trips, subscription opt-outs, and DPDP `account.erasure_request` events |
| `feature_flags` | Runtime killswitches & onboarding flags (`6` live rows) |
| `platform_settings` | Public-readable & admin-managed JSON config (`4` live rows) |
| `moderation_cases` | Creator trust & safety moderation records |
| `moderation_appeals` | Creator moderation appeals (`case_id`, `workspace_id`, `submitted_by`, `status`) |
| `support_tickets` | Creator/visitor support requests (`ticket_number`, `requester_user_id`, `status`) |
| `support_messages` | Threaded ticket replies (`ticket_id`, `visibility`) |

### Frozen Instagram Automation & Legacy IG (`9` tables)
- **v6 Frozen Tables (`6`):** `instagram_connections`, `instagram_webhook_events`, `automation_rules`, `automation_message_templates`, `automation_executions`, `automation_attempts`.
- **v0 Legacy Tables (`3`):** `instagram_accounts`, `legacy_automation_rules_v0`, `dm_logs`.

### Legacy v0 Link-in-Bio (`5` tables)
- `creator_pages`, `page_tabs`, `page_blocks`, `page_events`, `contact_messages` (retained pending founder retirement review in [05](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/05_LEGACY_RETIREMENT_PLAN.md)).

### Internal `private_integrations` Schema (`2` tables)
- `private_integrations.instagram_credentials`
- `private_integrations.job_queue` (`status` constraint allows: `ready`, `delayed`, `leased`, `completed`, `dead_letter`, `paused`)

---

## 3. PostgreSQL Enums (`15`) & Installed Extensions (`6`)

- **Enums (`public` schema):** `billing_interval`, `content_status`, `coupon_discount_type`, `coupon_duration_type`, `coupon_scope_type`, `dm_status`, `ig_connection_status`, `ig_execution_status`, `ig_match_mode`, `ig_target_scope`, `inquiry_status`, `plan_tier`, `product_module`, `subscription_status`, `trigger_type`.
- **Extensions:** `citext` (`public`), `uuid-ossp`, `pgcrypto`, `pg_stat_statements`, `supabase_vault` (`vault`), `plpgsql`.
