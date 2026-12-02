-- Publication state changes share the profile row lock with draft saves.
ALTER TABLE public.bio_profiles ADD COLUMN IF NOT EXISTS published_draft_version integer;
CREATE TABLE public.bio_publication_requests (
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  request_id uuid NOT NULL, actor_id uuid NOT NULL, action text NOT NULL,
  expected_version integer NOT NULL, result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,request_id)
);
ALTER TABLE public.bio_publication_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bio_publication_requests FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.bio_publication_requests TO service_role;

-- All visitor reads go through the current eligible snapshot. Members retain
-- their own workspace read policies for drafts and historical versions.
DROP POLICY IF EXISTS anon_read_published_bio_profiles ON public.bio_profiles;
DROP POLICY IF EXISTS public_read_published_blog_posts ON public.bio_blog_posts;
DROP POLICY IF EXISTS public_read_active_published_snapshot ON public.bio_published_versions;
REVOKE SELECT ON public.bio_published_versions FROM anon;
REVOKE EXECUTE ON FUNCTION public.publish_bio_snapshot(uuid,integer) FROM PUBLIC,anon,authenticated;

REVOKE INSERT,UPDATE,DELETE ON public.bio_profiles,public.bio_links,public.bio_gallery_items,
  public.bio_collaborations,public.bio_blog_posts,public.bio_published_versions FROM anon,authenticated;

-- Public pilot sites share one editor capacity. Historical commercial
-- entitlements remain intact for billing. The only creator write API is the
-- versioned studio transaction below, which enforces whole-collection limits.
DROP TRIGGER IF EXISTS trg_enforce_bio_blog_quota ON public.bio_blog_posts;
DROP TRIGGER IF EXISTS trg_enforce_bio_gallery_quota ON public.bio_gallery_items;
DROP TRIGGER IF EXISTS trg_enforce_bio_links_quota ON public.bio_links;

CREATE FUNCTION public.record_bio_handle_alias() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.handle_history(workspace_id,old_handle,new_handle)
    VALUES(NEW.workspace_id,OLD.handle::text,NEW.handle::text);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.record_bio_handle_alias() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER record_bio_handle_alias AFTER UPDATE OF handle ON public.bio_profiles
  FOR EACH ROW WHEN (OLD.handle IS DISTINCT FROM NEW.handle) EXECUTE FUNCTION public.record_bio_handle_alias();

-- Use the existing atomic draft writer, keeping the legacy publish flag private.
ALTER FUNCTION public.save_bio_studio(uuid,uuid,integer,jsonb,jsonb,jsonb,jsonb,jsonb,boolean)
  RENAME TO save_bio_studio_v1;
REVOKE ALL ON FUNCTION public.save_bio_studio_v1(uuid,uuid,integer,jsonb,jsonb,jsonb,jsonb,jsonb,boolean)
  FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.save_bio_studio(
  p_workspace_id uuid,p_actor_id uuid,p_expected_draft_version integer,p_profile jsonb,
  p_links jsonb,p_gallery jsonb,p_collaborations jsonb,p_blog_posts jsonb,p_publish boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_result jsonb; v_ids jsonb := '{}';
BEGIN
  IF jsonb_array_length(p_links)>100 OR jsonb_array_length(p_gallery)>200
    OR jsonb_array_length(p_collaborations)>100 OR jsonb_array_length(p_blog_posts)>100 THEN
    RAISE EXCEPTION 'Studio collection capacity exceeded.';
  END IF;
  IF p_publish IS TRUE THEN RAISE EXCEPTION 'Use the explicit publication operation.'; END IF;
  v_result := public.save_bio_studio_v1(p_workspace_id,p_actor_id,p_expected_draft_version,p_profile,
    p_links,p_gallery,p_collaborations,p_blog_posts,false);
  IF v_result->>'ok'='true' AND p_collaborations IS NOT NULL THEN
    UPDATE public.bio_collaborations c SET logo_media_id = NULLIF(i->>'logo_media_id','')::uuid
      FROM jsonb_array_elements(p_collaborations) i WHERE c.workspace_id=p_workspace_id
      AND c.position=(i->>'position')::integer AND i ? 'logo_media_id';
  END IF;
  IF v_result->>'ok' = 'true' THEN
    IF p_links IS NOT NULL THEN
      v_ids := v_ids || jsonb_build_object('links',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'position',position) ORDER BY position),'[]') FROM public.bio_links WHERE workspace_id=p_workspace_id));
    END IF;
    IF p_gallery IS NOT NULL THEN
      v_ids := v_ids || jsonb_build_object('gallery',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'position',position) ORDER BY position),'[]') FROM public.bio_gallery_items WHERE workspace_id=p_workspace_id));
    END IF;
    IF p_collaborations IS NOT NULL THEN
      v_ids := v_ids || jsonb_build_object('collaborations',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'position',position) ORDER BY position),'[]') FROM public.bio_collaborations WHERE workspace_id=p_workspace_id));
    END IF;
    IF p_blog_posts IS NOT NULL THEN
      v_ids := v_ids || jsonb_build_object('blogPosts',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'slug',slug) ORDER BY slug),'[]') FROM public.bio_blog_posts WHERE workspace_id=p_workspace_id));
    END IF;
  END IF;
  RETURN v_result || jsonb_build_object('savedIds',v_ids);
END $$;
REVOKE ALL ON FUNCTION public.save_bio_studio(uuid,uuid,integer,jsonb,jsonb,jsonb,jsonb,jsonb,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_bio_studio(uuid,uuid,integer,jsonb,jsonb,jsonb,jsonb,jsonb,boolean) TO service_role;

CREATE FUNCTION public.change_bio_publication(p_workspace_id uuid,p_actor_id uuid,p_expected_version integer,p_action text,p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_profile public.bio_profiles%ROWTYPE;
  v_request public.bio_publication_requests%ROWTYPE;
  v_saved jsonb; v_snapshot jsonb; v_result jsonb;
  v_snapshot_id uuid; v_public_version integer;
BEGIN
  IF p_request_id IS NULL OR p_expected_version IS NULL OR p_action IS NULL OR p_action NOT IN ('publish','unpublish') THEN
    RAISE EXCEPTION 'Invalid publication request.';
  END IF;
  IF NOT EXISTS (SELECT FROM public.workspaces w JOIN public.user_profiles u ON u.id=w.owner_id
    JOIN public.user_profiles actor ON actor.id=p_actor_id AND actor.account_status='active'
    WHERE w.id=p_workspace_id AND w.status IN ('active','past_due') AND u.account_status='active'
    AND (w.owner_id=p_actor_id OR EXISTS (SELECT FROM public.workspace_members wm
      WHERE wm.workspace_id=w.id AND wm.user_id=p_actor_id AND wm.role IN ('owner','admin','editor') AND wm.status='active'))) THEN
    RAISE EXCEPTION 'Workspace access denied.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO STRICT v_profile FROM public.bio_profiles WHERE workspace_id=p_workspace_id FOR UPDATE;
  SELECT * INTO v_request FROM public.bio_publication_requests WHERE workspace_id=p_workspace_id AND request_id=p_request_id;
  IF FOUND THEN
    IF (v_request.actor_id,v_request.action,v_request.expected_version) IS DISTINCT FROM (p_actor_id,p_action,p_expected_version) THEN
      RETURN jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','This request was already used for another change.');
    END IF;
    RETURN v_request.result;
  END IF;
  IF v_profile.draft_version<>p_expected_version THEN
    RETURN jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','Your site changed in another session. Reload before continuing.');
  END IF;
  IF p_action='publish' AND v_profile.moderation_state<>'normal' THEN
    RETURN jsonb_build_object('ok',false,'code','MODERATED','message','This website is under moderation.');
  END IF;
  IF p_action='publish' AND (SELECT value->>'enabled' FROM public.platform_settings WHERE key='public_bio_publishing_enabled')='false' THEN
    RETURN jsonb_build_object('ok',false,'code','PUBLISHING_PAUSED','message','Publishing is temporarily paused.');
  END IF;
  IF p_action='publish' AND (NOT v_profile.is_published OR v_profile.published_draft_version IS DISTINCT FROM v_profile.draft_version) THEN
    IF NOT (
      (COALESCE(v_profile.sections_visibility->>'links','true')<>'false' AND EXISTS (SELECT FROM public.bio_links WHERE bio_profile_id=v_profile.id AND is_visible))
      OR EXISTS (SELECT FROM public.bio_gallery_items WHERE bio_profile_id=v_profile.id AND status='published' AND
        (COALESCE(v_profile.sections_visibility->>'gallery','true')<>'false' OR (is_featured AND COALESCE(v_profile.sections_visibility->>'featured_work','true')<>'false')))
      OR (COALESCE(v_profile.sections_visibility->>'blog','true')<>'false' AND EXISTS (SELECT FROM public.bio_blog_posts WHERE bio_profile_id=v_profile.id AND status='published'))
      OR (COALESCE(v_profile.sections_visibility->>'collaborations','true')<>'false' AND EXISTS (SELECT FROM public.bio_collaborations WHERE bio_profile_id=v_profile.id AND status='published'))
    ) THEN RETURN jsonb_build_object('ok',false,'code','EMPTY_SITE','message','Add a visible link, project, collaboration or published article before publishing.'); END IF;

    -- Reuse snapshot serialization and the monotonic publication numbers. Only
    -- enrich the newly inserted snapshot, within this same transaction.
    v_saved := public.save_bio_studio_v1(p_workspace_id,p_actor_id,p_expected_version,'{}',null,null,null,null,true);
    IF v_saved#>>'{published,ok}' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Publication could not be committed.'; END IF;
    v_snapshot_id := (v_saved#>>'{published,published_version_id}')::uuid;
    SELECT snapshot_payload INTO STRICT v_snapshot FROM public.bio_published_versions WHERE id=v_snapshot_id;
    v_snapshot := jsonb_set(v_snapshot,'{profile}',(v_snapshot->'profile')||jsonb_build_object(
      'avatar_media_id',v_profile.avatar_media_id,'cover_media_id',v_profile.cover_media_id,
      'contact_form_enabled',COALESCE(v_profile.sections_visibility->'contact','true'::jsonb)));
    v_snapshot := jsonb_set(v_snapshot,'{blog_posts}',COALESCE((SELECT jsonb_agg(i.value||jsonb_build_object(
      'cover_media_id',b.cover_media_id,'cover_url',a.secure_url) ORDER BY i.ord)
      FROM jsonb_array_elements(v_snapshot->'blog_posts') WITH ORDINALITY i(value,ord)
      JOIN public.bio_blog_posts b ON b.id=(i.value->>'id')::uuid AND b.workspace_id=p_workspace_id
      LEFT JOIN public.media_assets a ON a.id=b.cover_media_id AND a.workspace_id=p_workspace_id),'[]'));
    v_snapshot := jsonb_set(v_snapshot,'{collaborations}',COALESCE((SELECT jsonb_agg(i.value||jsonb_build_object(
      'logo_media_id',c.logo_media_id,'logo_url',a.secure_url) ORDER BY i.ord)
      FROM jsonb_array_elements(v_snapshot->'collaborations') WITH ORDINALITY i(value,ord)
      JOIN public.bio_collaborations c ON c.id=(i.value->>'id')::uuid AND c.workspace_id=p_workspace_id
      LEFT JOIN public.media_assets a ON a.id=c.logo_media_id AND a.workspace_id=p_workspace_id),'[]'));
    UPDATE public.bio_published_versions SET snapshot_payload=v_snapshot WHERE id=v_snapshot_id;
    UPDATE public.bio_profiles SET published_draft_version=draft_version WHERE id=v_profile.id RETURNING * INTO v_profile;
  ELSIF p_action='unpublish' AND v_profile.is_published THEN
    UPDATE public.bio_profiles SET is_published=false,current_published_version_id=null,published_at=null,
      published_draft_version=null,draft_version=draft_version+1,updated_at=now()
      WHERE id=v_profile.id RETURNING * INTO v_profile;
  END IF;
  SELECT version_number INTO v_public_version FROM public.bio_published_versions WHERE id=v_profile.current_published_version_id;
  v_result := jsonb_build_object('ok',true,'draft_version',v_profile.draft_version,'published',v_profile.is_published,
    'published_draft_version',v_profile.published_draft_version,'handle',v_profile.handle,'version_number',v_public_version);
  INSERT INTO public.bio_publication_requests(workspace_id,request_id,actor_id,action,expected_version,result)
    VALUES(p_workspace_id,p_request_id,p_actor_id,p_action,p_expected_version,v_result);
  RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.change_bio_publication(uuid,uuid,integer,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.change_bio_publication(uuid,uuid,integer,text,uuid) TO service_role;

-- Keep the eligibility predicates identical for every public entry point.
CREATE VIEW public.current_public_bio_sites WITH (security_invoker = true) AS
  SELECT bp.id AS bio_profile_id,bp.workspace_id,bp.handle::text AS handle,
    pv.id AS version_id,pv.version_number,pv.published_at,pv.snapshot_payload
  FROM public.bio_profiles bp JOIN public.bio_published_versions pv
    ON pv.id=bp.current_published_version_id AND pv.workspace_id=bp.workspace_id AND pv.bio_profile_id=bp.id
  JOIN public.workspaces w ON w.id=bp.workspace_id JOIN public.user_profiles owner_profile ON owner_profile.id=w.owner_id
  WHERE bp.is_published AND bp.moderation_state='normal' AND w.status IN ('active','past_due') AND owner_profile.account_status='active';
REVOKE ALL ON public.current_public_bio_sites FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.public_get_bio(p_handle text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_handle text:=lower(trim(p_handle)); v_row public.current_public_bio_sites%ROWTYPE;
  s jsonb; vis jsonb; target text;
BEGIN
  SELECT * INTO v_row FROM public.current_public_bio_sites WHERE handle=v_handle;
  IF NOT FOUND THEN
    -- A reused handle belongs to its current owner, including when private.
    IF EXISTS (SELECT FROM public.bio_profiles WHERE handle::text=v_handle) THEN RETURN NULL; END IF;
    SELECT site.handle INTO target FROM public.handle_history h JOIN public.current_public_bio_sites site ON site.workspace_id=h.workspace_id
    WHERE lower(h.old_handle)=v_handle AND h.redirect_until>now() ORDER BY h.changed_at DESC LIMIT 1;
    IF target IS NOT NULL THEN RETURN jsonb_build_object('status','redirect','redirect_to',target); END IF;
    RETURN NULL;
  END IF;
  s:=v_row.snapshot_payload; vis:=s#>'{profile,sections_visibility}';
  IF vis->>'links'='false' THEN s:=jsonb_set(s,'{links}','[]'); END IF;
  IF vis->>'blog'='false' THEN s:=jsonb_set(s,'{blog_posts}','[]'); END IF;
  IF vis->>'collaborations'='false' THEN s:=jsonb_set(s,'{collaborations}','[]'); END IF;
  IF vis->>'about'='false' THEN s:=s #- '{profile,about_story}'; END IF;
  IF vis->>'gallery'='false' THEN
    s:=jsonb_set(s,'{gallery}',COALESCE((SELECT jsonb_agg(value) FROM (
      SELECT value FROM jsonb_array_elements(s->'gallery') WITH ORDINALITY i(value,ord)
      WHERE vis->>'featured_work' IS DISTINCT FROM 'false' AND value->>'is_featured'='true' ORDER BY ord LIMIT 1
    ) featured),'[]'));
  END IF;
  RETURN jsonb_build_object('status','ok','handle',v_row.handle,'workspace_id',v_row.workspace_id,
    'bio_profile_id',v_row.bio_profile_id,'version_number',v_row.version_number,'published_at',v_row.published_at,
    'allow_indexing',COALESCE(s#>'{profile,allow_indexing}','true'),'contact_enabled',
    (vis->>'contact' IS DISTINCT FROM 'false' AND s#>>'{profile,contact_form_enabled}' IS DISTINCT FROM 'false'),'snapshot',s);
END $$;
CREATE OR REPLACE FUNCTION public.public_list_bio_handles()
RETURNS TABLE(handle text,last_modified timestamptz,blog_slugs text[]) LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT site.handle,site.published_at,ARRAY(SELECT x->>'slug' FROM jsonb_array_elements(s.bio#>'{snapshot,blog_posts}') x WHERE x->>'slug' IS NOT NULL)
 FROM public.current_public_bio_sites site CROSS JOIN LATERAL (SELECT public.public_get_bio(site.handle) AS bio) s
 WHERE s.bio->>'allow_indexing' IS DISTINCT FROM 'false'
$$;

CREATE FUNCTION public.public_bio_link(p_token text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('url',item->>'url','workspace_id',site.workspace_id,'bio_profile_id',site.bio_profile_id,'link_id',item->>'id')
 FROM public.current_public_bio_sites site
 CROSS JOIN LATERAL jsonb_array_elements(site.snapshot_payload->'links') item
 WHERE site.snapshot_payload#>>'{profile,sections_visibility,links}' IS DISTINCT FROM 'false' AND item->>'opaque_token'=p_token LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.public_bio_link(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.public_bio_link(text) TO service_role;

REVOKE ALL ON FUNCTION public.public_get_bio(text),public.public_list_bio_handles() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_get_bio(text),public.public_list_bio_handles() TO anon,authenticated,service_role;
