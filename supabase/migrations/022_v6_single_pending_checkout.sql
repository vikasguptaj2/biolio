BEGIN;

-- A workspace may only have one unresolved Razorpay order. The API performs a
-- friendly check; this partial unique index also closes concurrent requests.
CREATE UNIQUE INDEX IF NOT EXISTS checkout_sessions_one_pending_per_workspace
  ON public.checkout_sessions (workspace_id)
  WHERE status = 'pending';

COMMIT;
