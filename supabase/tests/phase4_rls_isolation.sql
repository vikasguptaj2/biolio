-- Rollback-only tenant isolation test. Run with the Supabase SQL executor as a
-- database owner against a project with at least two creator workspaces.
-- It creates two synthetic Cloudinary metadata rows inside this transaction,
-- switches to each owner's authenticated JWT claims, then rolls everything back.
BEGIN;

SELECT set_config('biolio.test.owner_a', (
  SELECT owner_id::text FROM public.workspaces GROUP BY owner_id ORDER BY owner_id LIMIT 1 OFFSET 0
), true);
SELECT set_config('biolio.test.owner_b', (
  SELECT owner_id::text FROM public.workspaces GROUP BY owner_id ORDER BY owner_id LIMIT 1 OFFSET 1
), true);
SELECT set_config('biolio.test.run_id', gen_random_uuid()::text, true);

DO $setup$
DECLARE
  v_owner_a uuid := nullif(current_setting('biolio.test.owner_a', true), '')::uuid;
  v_owner_b uuid := nullif(current_setting('biolio.test.owner_b', true), '')::uuid;
  v_run_id text := current_setting('biolio.test.run_id', true);
BEGIN
  IF v_owner_a IS NULL OR v_owner_b IS NULL OR v_owner_a = v_owner_b THEN
    RAISE EXCEPTION 'RLS test requires two distinct creator workspace owners';
  END IF;

  INSERT INTO public.media_assets (
    workspace_id, uploaded_by, purpose, cloudinary_asset_id, cloudinary_public_id,
    resource_type, delivery_type, format, bytes, secure_url, lifecycle_state
  )
  SELECT w.id, w.owner_id, 'gallery', 'phase4-' || v_run_id || '-a',
         'phase4-rls-test/' || v_run_id || '/owner-a', 'image', 'upload', 'webp', 100,
         'https://res.cloudinary.com/biolio-test/image/upload/phase4-owner-a.webp', 'finalized'
    FROM public.workspaces w WHERE w.owner_id = v_owner_a ORDER BY w.id LIMIT 1;

  INSERT INTO public.media_assets (
    workspace_id, uploaded_by, purpose, cloudinary_asset_id, cloudinary_public_id,
    resource_type, delivery_type, format, bytes, secure_url, lifecycle_state
  )
  SELECT w.id, w.owner_id, 'gallery', 'phase4-' || v_run_id || '-b',
         'phase4-rls-test/' || v_run_id || '/owner-b', 'image', 'upload', 'webp', 100,
         'https://res.cloudinary.com/biolio-test/image/upload/phase4-owner-b.webp', 'finalized'
    FROM public.workspaces w WHERE w.owner_id = v_owner_b ORDER BY w.id LIMIT 1;

  -- Seed one reversible row in each private creator surface so the RLS checks
  -- prove both positive (own row) and negative (other tenant) visibility.
  INSERT INTO public.bio_links (workspace_id, bio_profile_id, title, url)
  SELECT w.id, bp.id, 'phase4-' || v_run_id || '-a', 'https://example.com/phase4-a'
    FROM public.workspaces w JOIN public.bio_profiles bp ON bp.workspace_id = w.id
   WHERE w.owner_id = v_owner_a ORDER BY w.id LIMIT 1;
  INSERT INTO public.bio_links (workspace_id, bio_profile_id, title, url)
  SELECT w.id, bp.id, 'phase4-' || v_run_id || '-b', 'https://example.com/phase4-b'
    FROM public.workspaces w JOIN public.bio_profiles bp ON bp.workspace_id = w.id
   WHERE w.owner_id = v_owner_b ORDER BY w.id LIMIT 1;

  INSERT INTO public.bio_gallery_items (workspace_id, bio_profile_id, media_asset_id, title)
  SELECT w.id, bp.id, ma.id, 'phase4-' || v_run_id || '-a'
    FROM public.workspaces w
    JOIN public.bio_profiles bp ON bp.workspace_id = w.id
    JOIN public.media_assets ma ON ma.workspace_id = w.id
   WHERE w.owner_id = v_owner_a AND ma.cloudinary_public_id = 'phase4-rls-test/' || v_run_id || '/owner-a'
   ORDER BY w.id LIMIT 1;
  INSERT INTO public.bio_gallery_items (workspace_id, bio_profile_id, media_asset_id, title)
  SELECT w.id, bp.id, ma.id, 'phase4-' || v_run_id || '-b'
    FROM public.workspaces w
    JOIN public.bio_profiles bp ON bp.workspace_id = w.id
    JOIN public.media_assets ma ON ma.workspace_id = w.id
   WHERE w.owner_id = v_owner_b AND ma.cloudinary_public_id = 'phase4-rls-test/' || v_run_id || '/owner-b'
   ORDER BY w.id LIMIT 1;

  INSERT INTO public.bio_collaborations (workspace_id, bio_profile_id, brand_name)
  SELECT w.id, bp.id, 'phase4-' || v_run_id || '-a'
    FROM public.workspaces w JOIN public.bio_profiles bp ON bp.workspace_id = w.id
   WHERE w.owner_id = v_owner_a ORDER BY w.id LIMIT 1;
  INSERT INTO public.bio_collaborations (workspace_id, bio_profile_id, brand_name)
  SELECT w.id, bp.id, 'phase4-' || v_run_id || '-b'
    FROM public.workspaces w JOIN public.bio_profiles bp ON bp.workspace_id = w.id
   WHERE w.owner_id = v_owner_b ORDER BY w.id LIMIT 1;

  INSERT INTO public.bio_blog_posts (workspace_id, bio_profile_id, title, slug)
  SELECT w.id, bp.id, 'phase4-' || v_run_id || '-a', 'phase4-' || v_run_id || '-a'
    FROM public.workspaces w JOIN public.bio_profiles bp ON bp.workspace_id = w.id
   WHERE w.owner_id = v_owner_a ORDER BY w.id LIMIT 1;
  INSERT INTO public.bio_blog_posts (workspace_id, bio_profile_id, title, slug)
  SELECT w.id, bp.id, 'phase4-' || v_run_id || '-b', 'phase4-' || v_run_id || '-b'
    FROM public.workspaces w JOIN public.bio_profiles bp ON bp.workspace_id = w.id
   WHERE w.owner_id = v_owner_b ORDER BY w.id LIMIT 1;

  INSERT INTO public.bio_contact_submissions (workspace_id, bio_profile_id, sender_name, sender_email, message)
  SELECT w.id, bp.id, 'Phase 4 Test', 'phase4-' || v_run_id || '-a@example.com', 'phase4-' || v_run_id || '-a'
    FROM public.workspaces w JOIN public.bio_profiles bp ON bp.workspace_id = w.id
   WHERE w.owner_id = v_owner_a ORDER BY w.id LIMIT 1;
  INSERT INTO public.bio_contact_submissions (workspace_id, bio_profile_id, sender_name, sender_email, message)
  SELECT w.id, bp.id, 'Phase 4 Test', 'phase4-' || v_run_id || '-b@example.com', 'phase4-' || v_run_id || '-b'
    FROM public.workspaces w JOIN public.bio_profiles bp ON bp.workspace_id = w.id
   WHERE w.owner_id = v_owner_b ORDER BY w.id LIMIT 1;

  INSERT INTO public.analytics_events (workspace_id, bio_profile_id, event_type, visitor_daily_hmac)
  SELECT w.id, bp.id, 'bio.page_view', 'phase4-' || v_run_id || '-a'
    FROM public.workspaces w JOIN public.bio_profiles bp ON bp.workspace_id = w.id
   WHERE w.owner_id = v_owner_a ORDER BY w.id LIMIT 1;
  INSERT INTO public.analytics_events (workspace_id, bio_profile_id, event_type, visitor_daily_hmac)
  SELECT w.id, bp.id, 'bio.page_view', 'phase4-' || v_run_id || '-b'
    FROM public.workspaces w JOIN public.bio_profiles bp ON bp.workspace_id = w.id
   WHERE w.owner_id = v_owner_b ORDER BY w.id LIMIT 1;

  INSERT INTO public.subscriptions (
    workspace_id, plan_id, plan_version, module, status, billing_interval,
    currency, base_amount_minor, discount_amount_minor, final_amount_minor,
    provider, provider_subscription_id
  )
  SELECT w.id, 'bio_creator', 1, 'bio', 'canceled', 'monthly', 'INR', 1, 0, 1,
         'razorpay', 'phase4-' || v_run_id || '-a'
    FROM public.workspaces w WHERE w.owner_id = v_owner_a ORDER BY w.id LIMIT 1;
  INSERT INTO public.subscriptions (
    workspace_id, plan_id, plan_version, module, status, billing_interval,
    currency, base_amount_minor, discount_amount_minor, final_amount_minor,
    provider, provider_subscription_id
  )
  SELECT w.id, 'bio_creator', 1, 'bio', 'canceled', 'monthly', 'INR', 1, 0, 1,
         'razorpay', 'phase4-' || v_run_id || '-b'
    FROM public.workspaces w WHERE w.owner_id = v_owner_b ORDER BY w.id LIMIT 1;

  INSERT INTO public.payments (workspace_id, provider, provider_payment_id, currency, amount_minor, status)
  SELECT w.id, 'razorpay', 'phase4-' || v_run_id || '-a', 'INR', 1, 'failed'
    FROM public.workspaces w WHERE w.owner_id = v_owner_a ORDER BY w.id LIMIT 1;
  INSERT INTO public.payments (workspace_id, provider, provider_payment_id, currency, amount_minor, status)
  SELECT w.id, 'razorpay', 'phase4-' || v_run_id || '-b', 'INR', 1, 'failed'
    FROM public.workspaces w WHERE w.owner_id = v_owner_b ORDER BY w.id LIMIT 1;

  INSERT INTO public.checkout_sessions (
    workspace_id, user_id, plan_id, plan_version, billing_interval,
    amount_minor, currency, idempotency_key, status
  )
  SELECT w.id, w.owner_id, 'bio_creator', 1, 'monthly', 1, 'INR', 'phase4-' || v_run_id || '-a', 'failed'
    FROM public.workspaces w WHERE w.owner_id = v_owner_a ORDER BY w.id LIMIT 1;
  INSERT INTO public.checkout_sessions (
    workspace_id, user_id, plan_id, plan_version, billing_interval,
    amount_minor, currency, idempotency_key, status
  )
  SELECT w.id, w.owner_id, 'bio_creator', 1, 'monthly', 1, 'INR', 'phase4-' || v_run_id || '-b', 'failed'
    FROM public.workspaces w WHERE w.owner_id = v_owner_b ORDER BY w.id LIMIT 1;
END
$setup$;

SELECT set_config('request.jwt.claim.sub', current_setting('biolio.test.owner_a'), true);
SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', current_setting('biolio.test.owner_a'), 'role', 'authenticated'
)::text, true);
SET LOCAL ROLE authenticated;

DO $owner_a$
DECLARE
  v_owner uuid := current_setting('biolio.test.owner_a')::uuid;
  v_run_id text := current_setting('biolio.test.run_id');
BEGIN
  IF auth.uid() IS DISTINCT FROM v_owner THEN RAISE EXCEPTION 'Owner A JWT claim mismatch'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.workspaces WHERE owner_id = v_owner) THEN RAISE EXCEPTION 'Owner A cannot read their workspace'; END IF;
  IF EXISTS (SELECT 1 FROM public.workspaces WHERE owner_id <> v_owner) THEN RAISE EXCEPTION 'Owner A can read a foreign workspace'; END IF;
  IF EXISTS (SELECT 1 FROM public.user_profiles WHERE id <> v_owner) THEN RAISE EXCEPTION 'Owner A can read a foreign user profile'; END IF;
  IF EXISTS (SELECT 1 FROM public.workspace_members wm WHERE NOT EXISTS (
      SELECT 1 FROM public.workspaces w WHERE w.id = wm.workspace_id AND w.owner_id = v_owner
  )) THEN RAISE EXCEPTION 'Owner A can read a foreign workspace membership'; END IF;
  IF EXISTS (SELECT 1 FROM public.bio_profiles p JOIN public.workspaces w ON w.id = p.workspace_id
      WHERE w.owner_id <> v_owner AND p.is_published = false) THEN RAISE EXCEPTION 'Owner A can read a foreign draft Bio profile'; END IF;
  IF EXISTS (SELECT 1 FROM public.media_assets WHERE workspace_id NOT IN (
      SELECT id FROM public.workspaces WHERE owner_id = v_owner
  )) THEN RAISE EXCEPTION 'Owner A can read a foreign media asset'; END IF;
  IF EXISTS (SELECT 1 FROM public.bio_contact_submissions m WHERE NOT EXISTS (
      SELECT 1 FROM public.workspaces w WHERE w.id = m.workspace_id AND w.owner_id = v_owner
  )) THEN RAISE EXCEPTION 'Owner A can read a foreign contact submission'; END IF;
  IF (SELECT count(*) FROM public.media_assets WHERE cloudinary_public_id = 'phase4-rls-test/' || v_run_id || '/owner-a') <> 1 THEN
    RAISE EXCEPTION 'Owner A cannot read their own media metadata';
  END IF;
  IF (SELECT count(*) FROM public.media_assets WHERE cloudinary_public_id = 'phase4-rls-test/' || v_run_id || '/owner-b') <> 0 THEN
    RAISE EXCEPTION 'Owner A can read Owner B media metadata';
  END IF;
  IF (SELECT count(*) FROM public.bio_links WHERE title = 'phase4-' || v_run_id || '-a') <> 1 OR
     (SELECT count(*) FROM public.bio_links WHERE title = 'phase4-' || v_run_id || '-b') <> 0 THEN
    RAISE EXCEPTION 'Owner A link rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.bio_gallery_items WHERE title = 'phase4-' || v_run_id || '-a') <> 1 OR
     (SELECT count(*) FROM public.bio_gallery_items WHERE title = 'phase4-' || v_run_id || '-b') <> 0 THEN
    RAISE EXCEPTION 'Owner A gallery rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.bio_collaborations WHERE brand_name = 'phase4-' || v_run_id || '-a') <> 1 OR
     (SELECT count(*) FROM public.bio_collaborations WHERE brand_name = 'phase4-' || v_run_id || '-b') <> 0 THEN
    RAISE EXCEPTION 'Owner A collaboration rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.bio_blog_posts WHERE title = 'phase4-' || v_run_id || '-a') <> 1 OR
     (SELECT count(*) FROM public.bio_blog_posts WHERE title = 'phase4-' || v_run_id || '-b') <> 0 THEN
    RAISE EXCEPTION 'Owner A blog rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.bio_contact_submissions WHERE message = 'phase4-' || v_run_id || '-a') <> 1 OR
     (SELECT count(*) FROM public.bio_contact_submissions WHERE message = 'phase4-' || v_run_id || '-b') <> 0 THEN
    RAISE EXCEPTION 'Owner A inquiry rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.analytics_events WHERE visitor_daily_hmac = 'phase4-' || v_run_id || '-a') <> 1 OR
     (SELECT count(*) FROM public.analytics_events WHERE visitor_daily_hmac = 'phase4-' || v_run_id || '-b') <> 0 THEN
    RAISE EXCEPTION 'Owner A analytics rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.subscriptions WHERE provider_subscription_id = 'phase4-' || v_run_id || '-a') <> 1 OR
     (SELECT count(*) FROM public.subscriptions WHERE provider_subscription_id = 'phase4-' || v_run_id || '-b') <> 0 THEN
    RAISE EXCEPTION 'Owner A subscription rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.payments WHERE provider_payment_id = 'phase4-' || v_run_id || '-a') <> 1 OR
     (SELECT count(*) FROM public.payments WHERE provider_payment_id = 'phase4-' || v_run_id || '-b') <> 0 THEN
    RAISE EXCEPTION 'Owner A payment rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.checkout_sessions WHERE idempotency_key = 'phase4-' || v_run_id || '-a') <> 1 OR
     (SELECT count(*) FROM public.checkout_sessions WHERE idempotency_key = 'phase4-' || v_run_id || '-b') <> 0 THEN
    RAISE EXCEPTION 'Owner A checkout rows are not isolated';
  END IF;
  IF has_table_privilege(current_user, 'public.media_assets', 'INSERT') THEN
    RAISE EXCEPTION 'Authenticated clients must not insert media rows directly';
  END IF;
END
$owner_a$;

RESET ROLE;
SELECT set_config('request.jwt.claim.sub', current_setting('biolio.test.owner_b'), true);
SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', current_setting('biolio.test.owner_b'), 'role', 'authenticated'
)::text, true);
SET LOCAL ROLE authenticated;

DO $owner_b$
DECLARE
  v_owner uuid := current_setting('biolio.test.owner_b')::uuid;
  v_run_id text := current_setting('biolio.test.run_id');
BEGIN
  IF auth.uid() IS DISTINCT FROM v_owner THEN RAISE EXCEPTION 'Owner B JWT claim mismatch'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.workspaces WHERE owner_id = v_owner) THEN RAISE EXCEPTION 'Owner B cannot read their workspace'; END IF;
  IF EXISTS (SELECT 1 FROM public.workspaces WHERE owner_id <> v_owner) THEN RAISE EXCEPTION 'Owner B can read a foreign workspace'; END IF;
  IF EXISTS (SELECT 1 FROM public.user_profiles WHERE id <> v_owner) THEN RAISE EXCEPTION 'Owner B can read a foreign user profile'; END IF;
  IF EXISTS (SELECT 1 FROM public.workspace_members wm WHERE NOT EXISTS (
      SELECT 1 FROM public.workspaces w WHERE w.id = wm.workspace_id AND w.owner_id = v_owner
  )) THEN RAISE EXCEPTION 'Owner B can read a foreign workspace membership'; END IF;
  IF EXISTS (SELECT 1 FROM public.bio_profiles p JOIN public.workspaces w ON w.id = p.workspace_id
      WHERE w.owner_id <> v_owner AND p.is_published = false) THEN RAISE EXCEPTION 'Owner B can read a foreign draft Bio profile'; END IF;
  IF EXISTS (SELECT 1 FROM public.media_assets WHERE workspace_id NOT IN (
      SELECT id FROM public.workspaces WHERE owner_id = v_owner
  )) THEN RAISE EXCEPTION 'Owner B can read a foreign media asset'; END IF;
  IF EXISTS (SELECT 1 FROM public.bio_contact_submissions m WHERE NOT EXISTS (
      SELECT 1 FROM public.workspaces w WHERE w.id = m.workspace_id AND w.owner_id = v_owner
  )) THEN RAISE EXCEPTION 'Owner B can read a foreign contact submission'; END IF;
  IF (SELECT count(*) FROM public.media_assets WHERE cloudinary_public_id = 'phase4-rls-test/' || v_run_id || '/owner-b') <> 1 THEN
    RAISE EXCEPTION 'Owner B cannot read their own media metadata';
  END IF;
  IF (SELECT count(*) FROM public.media_assets WHERE cloudinary_public_id = 'phase4-rls-test/' || v_run_id || '/owner-a') <> 0 THEN
    RAISE EXCEPTION 'Owner B can read Owner A media metadata';
  END IF;
  IF (SELECT count(*) FROM public.bio_links WHERE title = 'phase4-' || v_run_id || '-b') <> 1 OR
     (SELECT count(*) FROM public.bio_links WHERE title = 'phase4-' || v_run_id || '-a') <> 0 THEN
    RAISE EXCEPTION 'Owner B link rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.bio_gallery_items WHERE title = 'phase4-' || v_run_id || '-b') <> 1 OR
     (SELECT count(*) FROM public.bio_gallery_items WHERE title = 'phase4-' || v_run_id || '-a') <> 0 THEN
    RAISE EXCEPTION 'Owner B gallery rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.bio_collaborations WHERE brand_name = 'phase4-' || v_run_id || '-b') <> 1 OR
     (SELECT count(*) FROM public.bio_collaborations WHERE brand_name = 'phase4-' || v_run_id || '-a') <> 0 THEN
    RAISE EXCEPTION 'Owner B collaboration rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.bio_blog_posts WHERE title = 'phase4-' || v_run_id || '-b') <> 1 OR
     (SELECT count(*) FROM public.bio_blog_posts WHERE title = 'phase4-' || v_run_id || '-a') <> 0 THEN
    RAISE EXCEPTION 'Owner B blog rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.bio_contact_submissions WHERE message = 'phase4-' || v_run_id || '-b') <> 1 OR
     (SELECT count(*) FROM public.bio_contact_submissions WHERE message = 'phase4-' || v_run_id || '-a') <> 0 THEN
    RAISE EXCEPTION 'Owner B inquiry rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.analytics_events WHERE visitor_daily_hmac = 'phase4-' || v_run_id || '-b') <> 1 OR
     (SELECT count(*) FROM public.analytics_events WHERE visitor_daily_hmac = 'phase4-' || v_run_id || '-a') <> 0 THEN
    RAISE EXCEPTION 'Owner B analytics rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.subscriptions WHERE provider_subscription_id = 'phase4-' || v_run_id || '-b') <> 1 OR
     (SELECT count(*) FROM public.subscriptions WHERE provider_subscription_id = 'phase4-' || v_run_id || '-a') <> 0 THEN
    RAISE EXCEPTION 'Owner B subscription rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.payments WHERE provider_payment_id = 'phase4-' || v_run_id || '-b') <> 1 OR
     (SELECT count(*) FROM public.payments WHERE provider_payment_id = 'phase4-' || v_run_id || '-a') <> 0 THEN
    RAISE EXCEPTION 'Owner B payment rows are not isolated';
  END IF;
  IF (SELECT count(*) FROM public.checkout_sessions WHERE idempotency_key = 'phase4-' || v_run_id || '-b') <> 1 OR
     (SELECT count(*) FROM public.checkout_sessions WHERE idempotency_key = 'phase4-' || v_run_id || '-a') <> 0 THEN
    RAISE EXCEPTION 'Owner B checkout rows are not isolated';
  END IF;
  IF has_table_privilege(current_user, 'public.media_assets', 'INSERT') THEN
    RAISE EXCEPTION 'Authenticated clients must not insert media rows directly';
  END IF;
END
$owner_b$;

RESET ROLE;
SELECT 'phase4_rls_isolation_passed' AS result;
ROLLBACK;
