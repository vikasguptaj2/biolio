-- Keep historical template records and immutable published snapshots. Only the
-- three active templates can be selected for a new or edited creator site.
ALTER TABLE public.bio_templates ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT false;
ALTER TABLE public.bio_templates ALTER COLUMN is_active SET DEFAULT false;

INSERT INTO public.bio_templates (
  id, name, category, description, preview_image_url, default_theme_config, sort_order, is_premium, is_active
)
VALUES
  ('sunday-studio', 'Sunday Studio', 'Editorial portfolio',
   'A quiet split cover, serif headlines and generous space for photographs, case studies and essays.',
   '/templates/sunday-studio.webp', '{"bg":"#F8F5EE","surface":"#FFFDFA","ink":"#242822","accent":"#265542"}', 1, false, true),
  ('tokyo-cyber', 'Night Signal', 'Music & motion',
   'A stage-poster layout with oversized type, a midnight backdrop and lime accents for releases, shows and reels.',
   '/templates/tokyo-cyber.webp', '{"bg":"#121221","surface":"#202033","ink":"#F4F2FF","accent":"#CBF765"}', 2, false, true),
  ('brutalist-raw', 'Sticker Club', 'Art & illustration',
   'A bright paper collage with photo prints, offset edges and raspberry accents for sketches, crafts and visual experiments.',
   '/templates/brutalist-raw.webp', '{"bg":"#FFF3CB","surface":"#FFFCF4","ink":"#321E3B","accent":"#952B59"}', 3, false, true)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name, category = EXCLUDED.category, description = EXCLUDED.description,
  preview_image_url = EXCLUDED.preview_image_url, default_theme_config = EXCLUDED.default_theme_config,
  sort_order = EXCLUDED.sort_order, is_premium = false, is_active = true;

UPDATE public.bio_templates SET is_active = false
WHERE id NOT IN ('sunday-studio', 'tokyo-cyber', 'brutalist-raw') AND is_active IS DISTINCT FROM false;

-- Some installations also have the optional columns from the original seed.
DO $seed$
BEGIN
  IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name='bio_templates' AND column_name='min_tier') THEN
    UPDATE public.bio_templates SET min_tier = 'free' WHERE is_active;
  END IF;
  IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name='bio_templates' AND column_name='tokens') THEN
    UPDATE public.bio_templates SET tokens = tokens || default_theme_config WHERE is_active;
  END IF;
  IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name='bio_templates' AND column_name='default_tokens') THEN
    UPDATE public.bio_templates SET default_tokens = default_tokens || default_theme_config WHERE is_active;
  END IF;
END
$seed$;

ALTER POLICY public_read_bio_templates ON public.bio_templates USING (is_active);

UPDATE public.bio_profiles
SET template_id = CASE
      WHEN template_id IN ('studio-hours', 'obsidian-noir', 'electric-indigo', 'velvet-night') THEN 'tokyo-cyber'
      WHEN template_id IN ('soft-focus', 'sunset-amber', 'terracotta-warmth') THEN 'brutalist-raw'
      ELSE 'sunday-studio'
    END,
    draft_version = draft_version + 1,
    updated_at = now()
WHERE template_id NOT IN ('sunday-studio', 'tokyo-cyber', 'brutalist-raw');

DO $compat$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.bio_profiles'::regclass
      AND conname = 'bio_profiles_selectable_template'
  ) THEN
    ALTER TABLE public.bio_profiles ADD CONSTRAINT bio_profiles_selectable_template
      CHECK (template_id IN ('sunday-studio', 'tokyo-cyber', 'brutalist-raw'));
  END IF;

  -- `035_provision_template_and_public_projects.sql` sorts lexicographically
  -- before this timestamped file in fresh CLI resets and already supplies the
  -- hardened SECURITY DEFINER `provision_bio_workspace` overload.
  IF to_regprocedure('public.provision_bio_workspace(text,text,text,text)') IS NULL THEN
    EXECUTE $ddl$
      CREATE FUNCTION public.provision_bio_workspace(p_handle text, p_display_name text, p_creator_role text, p_template_id text)
      RETURNS jsonb
      LANGUAGE plpgsql
      SECURITY INVOKER
      SET search_path = ''
      AS $function$
      DECLARE
        v_result jsonb;
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM public.bio_templates WHERE id = p_template_id AND is_active) THEN
          RETURN jsonb_build_object('ok', false, 'code', 'INVALID_TEMPLATE', 'message', 'Choose a supported website template.');
        END IF;

        v_result := public.provision_workspace_and_claim_handle(p_handle, p_display_name, p_creator_role, ARRAY['bio']::text[]);
        IF (v_result->>'ok')::boolean IS DISTINCT FROM true THEN RETURN v_result; END IF;

        UPDATE public.bio_profiles SET template_id = p_template_id
        WHERE id = (v_result->>'bio_profile_id')::uuid AND workspace_id = (v_result->>'workspace_id')::uuid;
        IF NOT FOUND THEN RAISE EXCEPTION 'Could not assign the selected template to the new profile.'; END IF;
        RETURN v_result;
      END
      $function$;

      REVOKE ALL ON FUNCTION public.provision_bio_workspace(text,text,text,text) FROM PUBLIC, anon;
      GRANT EXECUTE ON FUNCTION public.provision_bio_workspace(text,text,text,text) TO authenticated, service_role;
    $ddl$;
  END IF;
END
$compat$;
