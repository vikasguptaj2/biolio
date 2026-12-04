# 02 — Complete Database Object Inventory

Verified against `src/types/database.types.ts` and live inspection of `ainjrwbmsndsypbblqqo` (`62` base tables across `public` and `private_integrations`, `1` view, `15` PostgreSQL enums, and `6` installed extensions).

---

## 1. Base Tables & View by Domain (`62` Base Tables + `1` View)

### Identity, Workspaces & Platform Protection (`8` tables)
| Table | Schema | Purpose |
| :--- | :--- | :--- |
| `user_profiles` | `public` | Mirror of `auth.users` with `account_status`, `email`, `full_name`, `avatar_url`, `suspended_reason`, `last_active_at` |
| `workspaces` | `public` | Creator tenant root (`owner_id`, `slug`, `name`, `creator_role`, `intended_modules`, `status`) |
| `workspace_members` | `public` | Tenant RBAC membership (`workspace_id`, `user_id`, `role`, `status`) |
| `workspace_entitlements` | `public` | Materialized tier quotas (`bio_tier`, `ig_tier`, `bio_state`, `ig_state`, feature limits) |
| `reserved_handles` | `public` | Blocked system/brand slugs (`49` prior + `'content'`, `'inquiries'` in `20261203153000`) |
| `handle_history` | `public` | Handle change audit and redirect window (`old_handle`, `new_handle`, `redirect_until`) |
| `data_requests` | `public` | DPDP export/erasure request ledger |
| `rate_limits` | `public` | Sliding-window rate limit buckets (`bucket_key`, `hits`, `expires_at`) |

### Biolio Bio Studio, Publishing & Media (`11` tables + `1` view)
| Object | Type | Purpose |
| :--- | :--- | :--- |
| `bio_profiles` | Table | Primary creator site draft & metadata (`handle`, `template_id`, `draft_version`, `is_published`, `moderation_state`) |
| `bio_published_versions` | Table | Immutable published JSON snapshots + version sequence (`snapshot`, `version_number`, `handle_at_publish`) |
| `bio_publication_requests` | Table | Idempotency ledger for publish/unpublish (`request_id`, `expected_version`, `result`) |
| `bio_templates` | Table | Template catalog (`8` rows remotely: `3` curated active, `5` inactive) |
| `bio_links` | Table | Creator links with opaque redirect token (`opaque_token`) |
| `bio_gallery_items` | Table | Portfolio visual works & video link items (`media_asset_id`, `external_url`, `status`) |
| `bio_collaborations` | Table | Brand collaborations / sponsorships (`brand_name`, `logo_media_id`, `status`) |
| `bio_blog_posts` | Table | Editorial posts (`content_json`, `sanitized_html`, `content_markdown`, `slug`, `status`) |
| `bio_contact_submissions` | Table | Visitor contact inquiries (`sender_name`, `sender_email`, `message`, `status`, `receipt`) |
| `media_assets` | Table | Cloudinary asset metadata & moderation/lifecycle state (`cloudinary_public_id`, `secure_url`, `lifecycle_state`) |
| `media_upload_intents` | Table | Pre-signed Cloudinary upload tracking (`actor_id`, `purpose`) |
| `public_published_bios` | View | Read-only SQL view over published, unmoderated bios (present live; omitted from generated TypeScript `Views`) |

### Analytics (`2` tables)
| Table | Purpose |
| :--- | :--- |
| `analytics_events` | Partition/retention event stream (`workspace_id`, `bio_profile_id`, `event_type`, `link_id`, `blog_post_id`, `visitor_daily_hmac`, `expires_at`) |
| `analytics_daily_aggregates` | Pre-aggregated daily metrics (`metric_date`, `workspace_id`) |

### Billing, Subscriptions, Payments & Promotions (`10` tables)
| Table | Purpose |
| :--- | :--- |
| `billing_plans` | Versioned plan definitions (`id`, `version`, `module`, `tier`, `currency`, `is_active_for_sale`, `entitlements`) |
| `subscriptions` | Workspace subscriptions & prepaid terms (`workspace_id`, `plan_id`, `module`, `status`, `cancel_at_period_end`) |
| `checkout_sessions` | Idempotent checkout tracking (`workspace_id`, `user_id`, `plan_id`, `coupon_redemption_id`, `status`) |
| `payments` | Captured/failed payment ledger (`provider_payment_id`, `amount_minor`, `refunded_amount_minor`, `status`) |
| `refund_events` | Idempotent refund reservations & Razorpay confirmation (`idempotency_key`, `payment_id`, `amount_minor`, `status`) |
| `provider_events` | Webhook deduplication ledger (`provider`, `provider_event_id`, `processing_status`) |
| `promotions` | Coupon campaign rules (`discount_type`, `discount_value`, `scope_type`, `currency`, `is_active`) |
| `coupon_code_batches` | Batch generator metadata |
| `coupon_codes` | Hashed single/multi-use codes (`code_hash`, `reserved_or_redeemed_count`) |
| `coupon_redemptions` | Checkout reservation & confirmation state (`idempotency_key`, `discount_minor`, `final_minor`, `status`) |

### Enterprise Admin, Audit & Operations (`15` tables)
| Table | Purpose |
| :--- | :--- |
| `admin_role_definitions` | Role catalog (`7` rows live; `mfa_enforced = false` under single-admin mode) |
| `admin_permission_definitions` | Granular permission catalog (`34` rows live, `is_high_risk` flags) |
| `admin_role_permissions` | Role-to-permission join (`66` rows live) |
| `admin_user_roles` | Active operator assignment (`super_admin` single active constraint, `mfa_enforced`) |
| `admin_sessions` | DB-backed session revocation/step-up/binding (`token_hash`, `ip_hash`, `user_agent_hash`, `last_seen_at`, `step_up_at`, `epoch`) |
| `admin_login_attempts` | Rate-limiting log for login & step-up attempts |
| `admin_mfa_factors` | Historical table retained for backward migration compatibility (unused in single-admin mode; locked via `deny_all_client_access`) |
| `admin_audit_logs` | Append-only privileged audit ledger (immutable via trigger `prevent_audit_log_mutation`) |
| `security_events` | Auth failures, rate-limit trips, and DPDP `account.erasure_request` events |
| `feature_flags` | Runtime killswitches & onboarding flags (`6` seeded rows in `20261203153000`) |
| `platform_settings` | Public-readable & admin-managed JSON config (`4` rows live) |
| `moderation_cases` | Creator trust & safety moderation records |
| `moderation_appeals` | Creator moderation appeals (`case_id`, `workspace_id`) |
| `support_tickets` | Creator/visitor support requests |
| `support_messages` | Threaded ticket replies (`ticket_id`, `visibility`) |

### Frozen Instagram Automation & Legacy IG (`9` tables)
- **v6 Frozen Tables (`6`):** `instagram_connections`, `instagram_webhook_events`, `automation_rules`, `automation_message_templates`, `automation_executions`, `automation_attempts`.
- **v0 Legacy Tables (`3`):** `instagram_accounts`, `legacy_automation_rules_v0`, `dm_logs`.

### Legacy v0 Link-in-Bio (`5` tables)
- `creator_pages`, `page_tabs`, `page_blocks`, `page_events`, `contact_messages` (retained pending founder review/retirement in [05](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/05_LEGACY_RETIREMENT_PLAN.md)).

### Internal `private_integrations` Schema (`2` tables)
- `private_integrations.instagram_credentials`
- `private_integrations.job_queue` (`status` allowed values: `ready`, `delayed`, `leased`, `completed`, `dead_letter`, `paused`)

---

## 2. PostgreSQL Enums (`15`) & Installed Extensions (`6`)

- **Enums (`public` schema):** `billing_interval`, `content_status`, `coupon_discount_type`, `coupon_duration_type`, `coupon_scope_type`, `dm_status`, `ig_connection_status`, `ig_execution_status`, `ig_match_mode`, `ig_target_scope`, `inquiry_status`, `plan_tier`, `product_module`, `subscription_status`, `trigger_type`.
- **Extensions:** `citext` (`public`), `uuid-ossp`, `pgcrypto`, `pg_stat_statements`, `supabase_vault` (`vault`), `plpgsql`.
