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
ROLLBACK;
