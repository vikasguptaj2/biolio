-- A browser retry gets the original receipt. The same sender's concurrent
-- submissions share a rate-limit lock before the count and insert.
ALTER TABLE public.bio_contact_submissions ADD COLUMN request_id uuid;
CREATE UNIQUE INDEX bio_inquiries_request_once ON public.bio_contact_submissions(bio_profile_id,request_id)
  WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS bio_inquiries_sender_window ON public.bio_contact_submissions(rate_limit_key_hmac,created_at);

CREATE FUNCTION public.submit_bio_inquiry(p_handle text,p_request_id uuid,p_ip_hash text,
  p_name text,p_email text,p_company text,p_budget text,p_message text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  site jsonb; existing public.bio_contact_submissions%ROWTYPE;
  profile_id uuid; workspace uuid; receipt uuid;
BEGIN
  IF p_request_id IS NULL OR p_ip_hash IS NULL OR p_ip_hash !~ '^[0-9a-f]{64}$'
    OR char_length(trim(p_name)) NOT BETWEEN 1 AND 100 OR char_length(trim(p_message)) NOT BETWEEN 5 AND 2000
    OR p_email IS NULL OR char_length(p_email)>254 OR p_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
  THEN RETURN jsonb_build_object('code','INVALID_INQUIRY'); END IF;

  -- Serialize with publish/unpublish and use the same visibility decision as the page.
  PERFORM 1 FROM public.bio_profiles WHERE handle::text=lower(trim(p_handle)) FOR SHARE;
  site := public.public_get_bio(p_handle);
  IF site->>'status' IS DISTINCT FROM 'ok' OR site->>'contact_enabled' IS DISTINCT FROM 'true' THEN
    RETURN jsonb_build_object('code','NOT_FOUND');
  END IF;
  profile_id := (site->>'bio_profile_id')::uuid;
  workspace := (site->>'workspace_id')::uuid;
  PERFORM pg_advisory_xact_lock(hashtextextended('biolio-inquiry-ip-'||p_ip_hash,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('biolio-inquiry-'||profile_id::text||p_request_id::text,0));

  SELECT * INTO existing FROM public.bio_contact_submissions WHERE bio_profile_id=profile_id AND request_id=p_request_id;
  IF FOUND THEN
    IF (existing.sender_name,existing.sender_email::text,existing.sender_company,existing.budget_range,existing.message)
      IS DISTINCT FROM (p_name,p_email,p_company,p_budget,p_message) THEN
      RETURN jsonb_build_object('code','CONFLICT');
    END IF;
    RETURN jsonb_build_object('code','DELIVERED','receipt',existing.id,'new',false);
  END IF;
  IF (SELECT count(*) FROM public.bio_contact_submissions WHERE rate_limit_key_hmac=p_ip_hash
    AND created_at>now()-interval '15 minutes')>=5 THEN RETURN jsonb_build_object('code','RATE_LIMITED'); END IF;
  INSERT INTO public.bio_contact_submissions(workspace_id,bio_profile_id,request_id,sender_name,sender_email,
    sender_company,budget_range,message,rate_limit_key_hmac,status)
    VALUES(workspace,profile_id,p_request_id,p_name,p_email,p_company,p_budget,p_message,p_ip_hash,'new') RETURNING id INTO receipt;
  RETURN jsonb_build_object('code','DELIVERED','receipt',receipt,'new',true,'workspace_id',workspace,'bio_profile_id',profile_id);
END $$;
REVOKE ALL ON FUNCTION public.submit_bio_inquiry(text,uuid,text,text,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.submit_bio_inquiry(text,uuid,text,text,text,text,text,text) TO service_role;
