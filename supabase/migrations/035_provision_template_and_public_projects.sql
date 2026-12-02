-- The draft tables are service-write only. Assign the onboarding template in
-- the same transaction that creates a workspace for the verified auth.uid().
CREATE OR REPLACE FUNCTION public.provision_bio_workspace(
  p_handle text, p_display_name text, p_creator_role text, p_template_id text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  result jsonb;
  actor uuid := auth.uid();
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION 'A creator session is required' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS (SELECT FROM public.bio_templates WHERE id=p_template_id AND is_active) THEN
    RETURN jsonb_build_object('ok',false,'code','INVALID_TEMPLATE','message','Choose a supported website template.');
  END IF;
  result := public.provision_workspace_and_claim_handle(p_handle,p_display_name,p_creator_role,ARRAY['bio']::text[]);
  IF result->>'status' IS DISTINCT FROM 'provisioned' THEN RETURN result; END IF;
  UPDATE public.bio_profiles b SET template_id=p_template_id FROM public.workspaces w
  WHERE b.workspace_id=w.id AND w.owner_id=actor AND w.id=(result->>'workspace_id')::uuid
    AND b.id=(result->>'bio_profile_id')::uuid AND NOT b.is_published;
  IF NOT FOUND THEN RAISE EXCEPTION 'Could not set the new portfolio template'; END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.provision_bio_workspace(text,text,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.provision_bio_workspace(text,text,text,text) TO authenticated,service_role;

-- The sitemap uses a small projection of the same eligible snapshot as pages.
CREATE FUNCTION public.public_list_bio_pages()
RETURNS TABLE(handle text,last_modified timestamptz,blog_slugs text[],project_ids text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT site.handle,site.published_at,
    ARRAY(SELECT post->>'slug' FROM jsonb_array_elements(site.snapshot_payload->'blog_posts') post
      WHERE site.snapshot_payload#>>'{profile,sections_visibility,blog}' IS DISTINCT FROM 'false'),
    ARRAY(SELECT item->>'id' FROM jsonb_array_elements(payload.bio#>'{snapshot,gallery}') item WHERE item->>'id' IS NOT NULL)
  FROM public.current_public_bio_sites site
  CROSS JOIN LATERAL (SELECT public.public_get_bio(site.handle) AS bio) payload
  WHERE site.snapshot_payload#>>'{profile,allow_indexing}' IS DISTINCT FROM 'false'
$$;
REVOKE ALL ON FUNCTION public.public_list_bio_pages() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_list_bio_pages() TO anon,authenticated,service_role;
