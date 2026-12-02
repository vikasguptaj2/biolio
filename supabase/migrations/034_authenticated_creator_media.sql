-- Keep original delivery URLs valid and bind new private delivery paths to a single media row.
ALTER TABLE public.media_assets
  ADD COLUMN IF NOT EXISTS alt_text text NOT NULL DEFAULT '' CHECK (char_length(alt_text) <= 400),
  DROP CONSTRAINT media_assets_secure_url_check,
  ADD CONSTRAINT media_assets_secure_url_check CHECK (
    secure_url ~* '^https://' OR secure_url = '/api/media/assets/' || id::text
  );
ALTER TABLE public.bio_gallery_items
  DROP CONSTRAINT bio_gallery_items_external_url_check,
  ADD CONSTRAINT bio_gallery_items_external_url_check CHECK (
    external_url IS NULL OR external_url ~* '^https://' OR
    (media_asset_id IS NOT NULL AND external_url = '/api/media/assets/' || media_asset_id::text)
  );

CREATE TABLE public.media_upload_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('avatar','cover','gallery','blog_cover','collab_logo')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX media_upload_intents_workspace_time ON public.media_upload_intents(workspace_id,created_at);
ALTER TABLE public.media_upload_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.media_upload_intents FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,DELETE ON public.media_upload_intents TO service_role;

CREATE FUNCTION public.reserve_media_upload(p_workspace uuid, p_actor uuid, p_purpose text) RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE ticket uuid;
BEGIN
  PERFORM 1 FROM public.workspaces WHERE id=p_workspace FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Workspace unavailable'; END IF;
  DELETE FROM public.media_upload_intents WHERE workspace_id=p_workspace AND created_at < now() - interval '1 day';
  IF (SELECT count(*) FROM public.media_upload_intents WHERE workspace_id=p_workspace AND created_at >= now() - interval '1 hour') >= 40 THEN RETURN NULL; END IF;
  INSERT INTO public.media_upload_intents(workspace_id,actor_id,purpose) VALUES(p_workspace,p_actor,p_purpose) RETURNING id INTO ticket;
  RETURN ticket;
END $$;
REVOKE ALL ON FUNCTION public.reserve_media_upload(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_media_upload(uuid,uuid,text) TO service_role;
