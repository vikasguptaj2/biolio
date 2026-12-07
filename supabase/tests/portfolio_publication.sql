-- Run as the database owner. All records and JWT claims exist only in this transaction.
BEGIN;
SELECT set_config('biolio.fixture_actor', gen_random_uuid()::text, true);
SELECT set_config('biolio.fixture_handle', 'qa' || substr(replace(current_setting('biolio.fixture_actor'),'-',''),1,20), true);
INSERT INTO auth.users(id, instance_id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
VALUES(current_setting('biolio.fixture_actor')::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
  current_setting('biolio.fixture_handle') || '@example.invalid', now(), '{}', '{}', now(), now());
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',current_setting('biolio.fixture_actor'),true);
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('biolio.fixture_actor'),'role','authenticated')::text,true);
DO $provision$
DECLARE h text := current_setting('biolio.fixture_handle'); result jsonb;
BEGIN
  result := public.provision_bio_workspace(h,'Portfolio fixture','Designer','tokyo-cyber');
  IF result->>'status' IS DISTINCT FROM 'provisioned' THEN RAISE EXCEPTION 'Onboarding failed: %',result; END IF;
  PERFORM set_config('biolio.fixture_workspace',result->>'workspace_id',true);
  IF public.provision_bio_workspace(h,'Portfolio fixture','Designer','tokyo-cyber')->>'status' IS DISTINCT FROM 'existing' THEN RAISE EXCEPTION 'Onboarding retry failed'; END IF;
END $provision$;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claim.sub','',true), set_config('request.jwt.claims','{"role":"anon"}',true);
DO $draft$
BEGIN
  IF public.public_get_bio(current_setting('biolio.fixture_handle')) IS NOT NULL THEN RAISE EXCEPTION 'Draft exposed before publication'; END IF;
END $draft$;
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims','{"role":"service_role"}',true);
DO $publish$
DECLARE
  ws uuid:=current_setting('biolio.fixture_workspace')::uuid; actor uuid:=current_setting('biolio.fixture_actor')::uuid;
  gallery jsonb; partners jsonb; stories jsonb;
  v integer; result jsonb; pub jsonb; request uuid:=gen_random_uuid(); asset uuid:=gen_random_uuid(); path text:='/api/media/assets/'||asset;
BEGIN
  SELECT draft_version INTO STRICT v FROM public.bio_profiles WHERE workspace_id=ws AND template_id='tokyo-cyber';
  INSERT INTO public.media_assets (id,workspace_id,uploaded_by,purpose,cloudinary_public_id,resource_type,delivery_type,format,bytes,secure_url,lifecycle_state,alt_text)
    VALUES(asset,ws,actor,'gallery','fixture/'||asset,'image','authenticated','webp',100,path,'finalized','Studio portrait');
  result:=public.save_bio_studio(ws,actor,v,'{"display_name":"Public fixture","allow_indexing":true}',
    '[{"title":"Project notes","url":"https://example.org/notes"}]',
    jsonb_build_array(jsonb_build_object('title','Selected work','media_type','image','media_asset_id',asset,'external_url',path),
      jsonb_build_object('title','Unreleased work','external_url','https://example.org/private.jpg','status','draft')),
    '[{"brand_name":"Archived partner","status":"archived"},{"brand_name":"Show partner","status":"draft"}]','[{"title":"Launch journal","slug":"launch-journal","status":"published"},{"title":"Work in progress","slug":"private-draft","status":"draft"}]',false);
  IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Save failed: %',result; END IF;
  v:=(result->>'draft_version')::int;
  -- Simulate a legacy client updating the collection without sending sibling status.
  SELECT jsonb_agg((to_jsonb(g)-'status') || CASE WHEN g.status='published' THEN '{"caption":"Edited"}'::jsonb ELSE '{}'::jsonb END ORDER BY position)
    INTO gallery FROM public.bio_gallery_items g WHERE workspace_id=ws;
  SELECT jsonb_agg((to_jsonb(c)-'status') || CASE WHEN brand_name='Show partner' THEN '{"status":"published"}'::jsonb ELSE '{}'::jsonb END ORDER BY position)
    INTO partners FROM public.bio_collaborations c WHERE workspace_id=ws;
  UPDATE public.bio_blog_posts SET status='soft_hidden' WHERE workspace_id=ws AND slug='private-draft';
  SELECT jsonb_agg(to_jsonb(b) || '{"status":"published"}'::jsonb) INTO stories FROM public.bio_blog_posts b WHERE workspace_id=ws;
  result:=public.save_bio_studio(ws,actor,v,'{}',null,gallery,partners,stories,false);
  IF result->>'ok' IS DISTINCT FROM 'true'
    OR (SELECT status FROM public.bio_gallery_items WHERE workspace_id=ws AND title='Unreleased work') IS DISTINCT FROM 'draft'
    OR (SELECT status FROM public.bio_collaborations WHERE workspace_id=ws AND brand_name='Archived partner') IS DISTINCT FROM 'archived'
    OR (SELECT status FROM public.bio_blog_posts WHERE workspace_id=ws AND slug='private-draft') IS DISTINCT FROM 'soft_hidden'
    THEN RAISE EXCEPTION 'Sibling edit changed private content status'; END IF;
  v:=(result->>'draft_version')::int;
  pub:=public.change_bio_publication(ws,actor,v,'publish',request);
  IF pub->>'published' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Publish failed: %',pub; END IF;
  IF public.change_bio_publication(ws,actor,v,'publish',request) IS DISTINCT FROM pub THEN RAISE EXCEPTION 'Publish retry changed the published version'; END IF;
  result:=public.save_bio_studio(ws,actor,(pub->>'draft_version')::int,'{"display_name":"New private draft"}',null,null,null,null,false);
  IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Second draft save failed'; END IF;
  IF public.change_bio_publication(ws,actor,v,'publish',gen_random_uuid())->>'code' IS DISTINCT FROM 'VERSION_CONFLICT' THEN RAISE EXCEPTION 'Stale version unexpectedly accepted'; END IF;
  PERFORM set_config('biolio.fixture_asset',asset::text,true);
END $publish$;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims','{"role":"anon"}',true);
DO $visitor$
DECLARE h text:=current_setting('biolio.fixture_handle'); site jsonb; post_slugs text[]; projects text[];
BEGIN
  site:=public.public_get_bio(h);
  IF site->>'status' IS DISTINCT FROM 'ok' OR site#>>'{snapshot,profile,display_name}' IS DISTINCT FROM 'Public fixture'
    OR site#>>'{snapshot,gallery,0,media_asset_id}' IS DISTINCT FROM current_setting('biolio.fixture_asset')
    OR site#>>'{snapshot,gallery,0,alt_text}' IS DISTINCT FROM 'Studio portrait'
    OR jsonb_array_length(site#>'{snapshot,gallery}') IS DISTINCT FROM 1
    OR jsonb_array_length(site#>'{snapshot,collaborations}') IS DISTINCT FROM 1
    OR site#>>'{snapshot,collaborations,0,brand_name}' IS DISTINCT FROM 'Show partner'
    OR jsonb_array_length(site#>'{snapshot,blog_posts}') IS DISTINCT FROM 1
    OR site#>>'{snapshot,blog_posts,0,slug}' IS DISTINCT FROM 'launch-journal'
    THEN RAISE EXCEPTION 'Visitor snapshot does not match publication'; END IF;
  SELECT blog_slugs,project_ids INTO STRICT post_slugs,projects FROM public.public_list_bio_pages() WHERE handle=h;
  IF post_slugs IS DISTINCT FROM ARRAY['launch-journal'] OR projects IS DISTINCT FROM ARRAY[site#>>'{snapshot,gallery,0,id}'] THEN RAISE EXCEPTION 'Public site missing from sitemap'; END IF;
END $visitor$;
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims','{"role":"service_role"}',true);
DO $inquiry$
DECLARE
  ws uuid:=current_setting('biolio.fixture_workspace')::uuid; actor uuid:=current_setting('biolio.fixture_actor')::uuid;
  h text:=current_setting('biolio.fixture_handle'); request uuid:=gen_random_uuid(); fingerprint text:=repeat(replace(request::text,'-',''),2);
  first_result jsonb; retry jsonb; v integer;
BEGIN
  first_result:=public.submit_bio_inquiry(h,request,fingerprint,'Visitor','fixture@example.invalid',null,null,'Inquiry about the portfolio');
  retry:=public.submit_bio_inquiry(h,request,fingerprint,'Visitor','fixture@example.invalid',null,null,'Inquiry about the portfolio');
  IF first_result->>'new' IS DISTINCT FROM 'true' OR retry->>'new' IS DISTINCT FROM 'false'
    OR retry->>'receipt' IS DISTINCT FROM first_result->>'receipt' OR (SELECT count(*) FROM public.bio_contact_submissions WHERE workspace_id=ws AND request_id=request)<>1
    THEN RAISE EXCEPTION 'Inquiry receipt or retry failed: %, %',first_result,retry; END IF;
  SELECT draft_version INTO STRICT v FROM public.bio_profiles WHERE workspace_id=ws;
  IF public.change_bio_publication(ws,actor,v,'unpublish',gen_random_uuid())->>'published' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Unpublish failed'; END IF;
  IF public.submit_bio_inquiry(h,gen_random_uuid(),fingerprint,'Visitor','fixture@example.invalid',null,null,'Another inquiry')->>'code' IS DISTINCT FROM 'NOT_FOUND' THEN RAISE EXCEPTION 'Unpublished form accepted inquiry'; END IF;
END $inquiry$;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims','{"role":"anon"}',true);
DO $withdrawn$
BEGIN
  IF public.public_get_bio(current_setting('biolio.fixture_handle')) IS NOT NULL OR EXISTS(SELECT FROM public.public_list_bio_pages() WHERE handle=current_setting('biolio.fixture_handle')) THEN RAISE EXCEPTION 'Unpublished site remained public'; END IF;
END $withdrawn$;
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims','{"role":"service_role"}',true);
DO $media_concurrency$
DECLARE
  ws uuid := current_setting('biolio.fixture_workspace')::uuid;
  actor uuid := current_setting('biolio.fixture_actor')::uuid;
  asset uuid := current_setting('biolio.fixture_asset')::uuid;
  retired_asset uuid := gen_random_uuid();
  inline_asset uuid := gen_random_uuid();
  retire_res jsonb;
  refs_res jsonb;
  save_res jsonb;
  intent_claimed uuid;
  intent_finalized uuid;
  claimed_rows record;
  claimed_ids uuid[] := ARRAY[]::uuid[];
  fin_res jsonb;
  v integer;
BEGIN
  -- 1. Draft reference from gallery blocks retirement
  retire_res := public.begin_media_asset_retirement(ws, asset);
  IF retire_res->>'outcome' <> 'in_use' OR retire_res->>'scope' <> 'draft' THEN
    RAISE EXCEPTION 'Draft gallery asset must block retirement cleanly: %', retire_res;
  END IF;

  -- 2. Inline TipTap image URL reference inside blog post protects asset in draft + live snapshot
  INSERT INTO public.media_assets (id, workspace_id, uploaded_by, purpose, cloudinary_public_id, resource_type, delivery_type, format, bytes, secure_url, lifecycle_state)
    VALUES (inline_asset, ws, actor, 'gallery', 'fixture/' || inline_asset, 'image', 'authenticated', 'png', 64, '/api/media/assets/' || inline_asset, 'finalized');
  INSERT INTO public.media_assets (id, workspace_id, uploaded_by, purpose, cloudinary_public_id, resource_type, delivery_type, format, bytes, secure_url, lifecycle_state)
    VALUES (retired_asset, ws, actor, 'gallery', 'fixture/' || retired_asset, 'image', 'authenticated', 'png', 64, '/api/media/assets/' || retired_asset, 'finalized');

  SELECT draft_version INTO STRICT v FROM public.bio_profiles WHERE workspace_id = ws;
  save_res := public.save_bio_studio(
    ws, actor, v, '{}', null, '[]', null,
    jsonb_build_array(jsonb_build_object(
      'title', 'Inline Image Story',
      'slug', 'inline-image-story',
      'status', 'published',
      'content_json', jsonb_build_object(
        'type', 'doc',
        'content', jsonb_build_array(jsonb_build_object('type', 'image', 'attrs', jsonb_build_object('src', '/api/media/assets/' || inline_asset)))
      )
    )),
    false
  );
  IF save_res->>'ok' <> 'true' THEN
    RAISE EXCEPTION 'Studio inline image save failed: %', save_res;
  END IF;
  v := (save_res->>'draft_version')::int;

  refs_res := public.get_workspace_media_references(ws);
  IF NOT ((refs_res->'draftIds') @> to_jsonb(inline_asset::text)) THEN
    RAISE EXCEPTION 'Inline TipTap image missing from draft references: %', refs_res;
  END IF;

  -- Publish so inline_asset is also protected in live snapshot, even if removed from draft next
  IF (public.change_bio_publication(ws, actor, v, 'publish', gen_random_uuid())->>'published') IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Republish failed for inline image check';
  END IF;
  IF (public.begin_media_asset_retirement(ws, inline_asset)->>'scope') <> 'live' THEN
    RAISE EXCEPTION 'Inline TipTap asset in published snapshot must report live in_use';
  END IF;

  -- 3. Unused asset transitions pending_delete -> Studio save cannot attach retired asset -> complete deleted
  retire_res := public.begin_media_asset_retirement(ws, retired_asset);
  IF retire_res->>'outcome' <> 'marked_pending_delete' THEN
    RAISE EXCEPTION 'Unused asset must mark pending_delete: %', retire_res;
  END IF;
  SELECT draft_version INTO STRICT v FROM public.bio_profiles WHERE workspace_id = ws;
  save_res := public.save_bio_studio(
    ws, actor, v, '{}', null,
    jsonb_build_array(jsonb_build_object('title', 'Raced Retired Image', 'media_type', 'image', 'media_asset_id', retired_asset, 'external_url', '/api/media/assets/' || retired_asset)),
    null, null, false
  );
  IF save_res->>'ok' <> 'false' OR save_res->>'code' <> 'INVALID_MEDIA_REFERENCE' THEN
    RAISE EXCEPTION 'Studio save must reject pending_delete asset atomically: %', save_res;
  END IF;
  PERFORM public.complete_media_asset_retirement(ws, retired_asset);
  IF (SELECT lifecycle_state FROM public.media_assets WHERE id = retired_asset) <> 'deleted' THEN
    RAISE EXCEPTION 'complete_media_asset_retirement did not mark asset deleted';
  END IF;

  -- 4. Bounded stale intent claim protects finalized asset and rejects late finalization
  INSERT INTO public.media_upload_intents (id, workspace_id, actor_id, purpose, created_at)
    VALUES
      (gen_random_uuid(), ws, actor, 'gallery', now() - interval '2 days'),
      (inline_asset, ws, actor, 'gallery', now() - interval '2 days')
    ON CONFLICT DO NOTHING;
  DELETE FROM public.media_upload_intents WHERE workspace_id = ws;
  intent_claimed := gen_random_uuid();
  intent_finalized := inline_asset;
  INSERT INTO public.media_upload_intents (id, workspace_id, actor_id, purpose, created_at)
    VALUES
      (intent_claimed, ws, actor, 'gallery', now() - interval '2 days'),
      (intent_finalized, ws, actor, 'gallery', now() - interval '2 days');
  FOR claimed_rows IN SELECT * FROM public.claim_stale_media_upload_intents(now() - interval '1 day', 50) LOOP
    claimed_ids := array_append(claimed_ids, claimed_rows.id);
    IF claimed_rows.id = intent_finalized AND claimed_rows.has_media_asset IS NOT TRUE THEN
      RAISE EXCEPTION 'Finalized stale intent must report has_media_asset = true';
    END IF;
    IF claimed_rows.id = intent_claimed AND claimed_rows.has_media_asset IS TRUE THEN
      RAISE EXCEPTION 'Abandoned stale intent must report has_media_asset = false';
    END IF;
  END LOOP;
  IF NOT (claimed_ids @> ARRAY[intent_claimed, intent_finalized]) THEN
    RAISE EXCEPTION 'Expected claimed stale intents missing: %', claimed_ids;
  END IF;
  fin_res := public.finalize_media_upload(
    intent_claimed, ws, actor, 'gallery', 'late', 'cld_late', 'fixture/late', 'png', 100, 1, 1
  );
  IF fin_res->>'ok' <> 'false' OR fin_res->>'code' <> 'ASSET_RETIRED' THEN
    RAISE EXCEPTION 'finalize_media_upload must reject cleanup-claimed intent: %', fin_res;
  END IF;
  PERFORM public.release_failed_media_upload_intents(ARRAY[intent_claimed]);
  IF (SELECT cleanup_claimed_at FROM public.media_upload_intents WHERE id = intent_claimed) IS NOT NULL THEN
    RAISE EXCEPTION 'release_failed_media_upload_intents did not clear claim timestamp';
  END IF;
END $media_concurrency$;
ROLLBACK;
