-- Capture image URLs and descriptions with each new publication, including drafts
-- imported before the editor began mirroring attachment URLs into theme_config.
CREATE FUNCTION public.snapshot_bio_image_details() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE images jsonb; gallery jsonb;
BEGIN
  SELECT jsonb_strip_nulls(jsonb_build_object('avatar_url',a.secure_url,'cover_url',c.secure_url))
  INTO images FROM public.bio_profiles p
  LEFT JOIN public.media_assets a ON a.id=p.avatar_media_id AND a.workspace_id=p.workspace_id
    AND a.resource_type='image' AND a.lifecycle_state IN ('finalized','published')
  LEFT JOIN public.media_assets c ON c.id=p.cover_media_id AND c.workspace_id=p.workspace_id
    AND c.resource_type='image' AND c.lifecycle_state IN ('finalized','published')
  WHERE p.id=NEW.bio_profile_id AND p.workspace_id=NEW.workspace_id;
  NEW.snapshot_payload:=jsonb_set(NEW.snapshot_payload,'{profile}',(NEW.snapshot_payload->'profile') || COALESCE(images,'{}'));
  SELECT COALESCE(jsonb_agg(
    CASE WHEN a.id IS NULL THEN item.value ELSE item.value || jsonb_build_object('external_url',a.secure_url,'alt_text',a.alt_text) END
    ORDER BY item.ord),'[]') INTO gallery
  FROM jsonb_array_elements(NEW.snapshot_payload->'gallery') WITH ORDINALITY item(value,ord)
  LEFT JOIN public.media_assets a ON a.id=(item.value->>'media_asset_id')::uuid AND a.workspace_id=NEW.workspace_id
    AND a.resource_type='image' AND a.lifecycle_state IN ('finalized','published');
  NEW.snapshot_payload:=jsonb_set(NEW.snapshot_payload,'{gallery}',gallery);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.snapshot_bio_image_details() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER capture_bio_image_details BEFORE INSERT ON public.bio_published_versions
  FOR EACH ROW EXECUTE FUNCTION public.snapshot_bio_image_details();
