-- Reserve /invite system route handle so creators cannot claim biolio.site/invite (Audit B-25)
BEGIN;

INSERT INTO public.reserved_handles (handle, reason)
VALUES ('invite'::public.citext, 'system_route_invite')
ON CONFLICT (handle) DO NOTHING;

COMMIT;
