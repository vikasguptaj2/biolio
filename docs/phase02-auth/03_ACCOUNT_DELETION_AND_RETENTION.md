# Biolio Phase 02 — Account Deletion Concurrency, Recovery & Retention Policy

## Checkpoint & Lease Workflow (`erase.ts`, `reconcile.ts`, `delete/route.ts`)

Owner-initiated account closure flows through [`executeAccountErasure`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/lib/server/account/erase.ts) from [`app/api/account/delete/route.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/account/delete/route.ts) and is reconciled if interrupted via [`reconcileStalledAccountDeletions`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/lib/server/account/reconcile.ts) / [`app/api/jobs/reconcile/route.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/jobs/reconcile/route.ts):

1. **Atomic Request & Lease Claiming:**
   - Partial unique index `uidx_data_requests_one_active_deletion` enforces at most one active (`pending_verification | verified | processing | legal_hold`) deletion request per `(user_id, workspace_id)`.
   - `claim_or_create_account_deletion` acquires a transaction-scoped advisory lock (`pg_advisory_xact_lock`), enforces `legal_hold` (`409 LEGAL_HOLD`), idempotently returns already-`completed` records, rejects concurrent workers or duplicate requests with `in_progress` (`409 DELETION_IN_PROGRESS`) when an unexpired foreign `leaseOwner` holds the row, and otherwise stamps `{ leaseOwner, leaseExpiresAt }` into `completion_summary`.
2. **Checkpointed Idempotent Steps & Lease Renewal / Fencing:**
   - Step checkpoints (`auditLogged`, `igRevoked`, `rulesDisabled`, `bioUnpublished`, `workspaceClosed`, `profileAnonymized`, `authDisabled`) persist incrementally through `update_account_deletion_progress` (`updateAccountDeletionProgressWithDb`), which atomically checks `leaseOwner` + unexpired `leaseExpiresAt` and extends the 60-second lease on every checkpoint (including an explicit renewal right before external Supabase Auth disablement).
   - Final completion passes through `complete_account_deletion` (`completeAccountDeletionWithDb`), verifying active lease ownership before setting `status = 'completed'`.
   - If an external step stalls past the 60s lease and another worker or `resumeStalledDeletionRequest` takes over, the stale worker receives `409 DELETION_LEASE_LOST` and aborts immediately without overwriting newer checkpoints or final state.
   - If finalization (`status = 'completed'`) fails transiently after Auth login disablement (`ban_duration: "876000h"`), `resumeStalledDeletionRequest` resumes cleanly once the lease expires or releases without requiring the confirmation slug or repeating irreversible steps.
3. **Session Invalidation:**
   - Upon completion (including already-completed idempotent calls), `supabase.auth.signOut({ scope: "global" })` executes and logs warnings without rolling back already-committed account disablement.

## Truthful Retention, Export Scope & Anonymization Boundaries

### DPDP Account Data Export ([`app/api/account/export/route.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/account/export/route.ts))
- **Exported Creator & Workspace Data:** Creator account profile (`user_profiles`), workspace & membership metadata, bio profile, links, portfolio items/projects (`bio_gallery_items`, covering `image`, `video_embed`, and `project` items), collaborations, journal blog posts (`bio_blog_posts`), publication index (`bio_published_versions` — `id, version_number, handle_at_publish, published_at`), uploaded media metadata (`media_assets`), visitor inquiries (`bio_contact_submissions`), saved automation rule metadata, billing summaries (`subscriptions`, `payments`, `checkout_sessions`), and privacy requests (`data_requests`).
- **Intentional Omissions & Redactions:**
  - Internal secrets and security artifacts are strictly excluded (`bio_contact_submissions.rate_limit_key_hmac`, `private_integrations.instagram_credentials`, Cloudinary `cloudinary_public_id` / `cloudinary_asset_id`, session `token_hash`, auth password hashes).
  - Historical large `snapshot_payload` JSON blobs on `bio_published_versions` are omitted to bound export size (active content is included in `bio_studio`).
  - Operational/secondary tables (`handle_history`, `refund_events`, `coupon_redemptions`, `support_tickets`, `analytics_events`, `security_events`, `admin_audit_logs`) are excluded from the self-service bundle in this phase.

### Account Closure Retention Boundaries
Account closure does **not** claim universal physical wipe of every historical artifact. As reflected in UI copy ([`settings-form.tsx`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/dashboard/settings/settings-form.tsx)) and closure summaries ([`erase.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/lib/server/account/erase.ts)):

- **Removed / Revoked / Anonymized:** Active `bio_profiles` unpublished and personal display fields cleared/anonymized; workspace marked `closed_anonymized` with `[Deleted Workspace]`; `user_profiles` marked `suspended` with anonymized synthetic email; Instagram credentials purged (`delete_instagram_credentials`) and connections marked `revoked`; automation rules disabled; Supabase Auth login banned & anonymized.
- **Retained Where Applicable:** Statutory financial/billing records (`subscriptions`, `payments`, `refund_events` via `ON DELETE SET NULL`), audit/compliance logs (`admin_audit_logs`, `security_events`, `data_requests`), immutable published snapshot history (`bio_published_versions`), and external media assets/CDN objects (Cloudinary media lifecycle cleanup is deferred to Phase 05).
