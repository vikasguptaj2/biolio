-- =============================================================================
-- BIOLIO INSTADM PHASE 8 — DETAILED WORKSPACE ANALYTICS & CHANNEL FILTERS
-- File: supabase/migrations/20261218030000_instadm_phase8_analytics_filters.sql
--
-- Forward-only migration preserving v1 `instadm_get_workspace_analytics`,
-- all BioLink tables, RLS tenant boundaries, and fail-closed live flags.
-- =============================================================================

BEGIN;

CREATE INDEX IF NOT EXISTS idx_instadm_deliveries_ws_conn_created
  ON public.instadm_deliveries (workspace_id, connection_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_instadm_link_clicks_ws_clicked
  ON public.instadm_link_clicks (workspace_id, clicked_at DESC);

CREATE OR REPLACE FUNCTION public.instadm_get_workspace_analytics_v2(
  p_workspace_id UUID,
  p_provider_mode TEXT DEFAULT NULL,
  p_days INTEGER DEFAULT 30,
  p_connection_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_days INTEGER := LEAST(GREATEST(COALESCE(p_days, 30), 1), 90);
  v_from TIMESTAMPTZ := v_now - pg_catalog.make_interval(days => v_days);
  v_mode TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_provider_mode, '')), '');
  v_triggered INTEGER := 0;
  v_sent INTEGER := 0;
  v_failed INTEGER := 0;
  v_awaiting_action INTEGER := 0;
  v_outcome_unknown INTEGER := 0;
  v_pending INTEGER := 0;
  v_skipped INTEGER := 0;
  v_unique_clicks INTEGER := 0;
  v_total_clicks INTEGER := 0;
  v_contacts INTEGER := 0;
  v_active_rules INTEGER := 0;
  v_channels INTEGER := 0;
  v_daily JSONB;
  v_top_automations JSONB;
  v_top_links JSONB;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_workspace_id IS NULL THEN
    RAISE EXCEPTION 'p_workspace_id is required.' USING ERRCODE = '22023';
  END IF;

  IF v_mode IS NOT NULL AND v_mode NOT IN ('sandbox', 'live') THEN
    RAISE EXCEPTION 'Invalid p_provider_mode: %', v_mode USING ERRCODE = '22023';
  END IF;

  -- Aggregate delivery counts + granular status breakdown scoped by workspace/mode/channel
  SELECT
    pg_catalog.count(*)::INTEGER,
    pg_catalog.count(*) FILTER (WHERE d.status = 'SENT')::INTEGER,
    pg_catalog.count(*) FILTER (WHERE d.status IN ('FAILED', 'EXPIRED'))::INTEGER,
    pg_catalog.count(*) FILTER (WHERE d.status = 'AWAITING_RESPONSE')::INTEGER,
    pg_catalog.count(*) FILTER (WHERE d.status = 'OUTCOME_UNKNOWN')::INTEGER,
    pg_catalog.count(*) FILTER (WHERE d.status IN ('PLANNED', 'QUEUED', 'PROCESSING'))::INTEGER,
    pg_catalog.count(*) FILTER (WHERE d.status IN ('SKIPPED', 'CANCELED', 'SUPPRESSED'))::INTEGER
    INTO v_triggered, v_sent, v_failed, v_awaiting_action, v_outcome_unknown, v_pending, v_skipped
    FROM public.instadm_deliveries d
    JOIN public.instagram_connections ic
      ON ic.id = d.connection_id
     AND ic.workspace_id = p_workspace_id
   WHERE d.workspace_id = p_workspace_id
     AND d.created_at >= v_from
     AND (v_mode IS NULL OR ic.provider_mode = v_mode)
     AND (p_connection_id IS NULL OR ic.id = p_connection_id);

  -- Aggregate unique visitors + raw link clicks
  SELECT
    pg_catalog.count(DISTINCT c.visitor_hash)::INTEGER,
    pg_catalog.count(*)::INTEGER
    INTO v_unique_clicks, v_total_clicks
    FROM public.instadm_link_clicks c
    JOIN public.instadm_tracked_links l
      ON l.id = c.link_id
     AND l.workspace_id = p_workspace_id
    JOIN public.automation_rules ar
      ON ar.id = l.rule_id
     AND ar.workspace_id = p_workspace_id
    JOIN public.instagram_connections ic
      ON ic.id = ar.instagram_connection_id
     AND ic.workspace_id = p_workspace_id
   WHERE c.workspace_id = p_workspace_id
     AND c.clicked_at >= v_from
     AND (v_mode IS NULL OR ic.provider_mode = v_mode)
     AND (p_connection_id IS NULL OR ic.id = p_connection_id);

  -- Active contacts seen/interacted during selected window
  SELECT pg_catalog.count(*)::INTEGER
    INTO v_contacts
    FROM public.instadm_contacts ct
    JOIN public.instagram_connections ic
      ON ic.id = ct.connection_id
     AND ic.workspace_id = p_workspace_id
   WHERE ct.workspace_id = p_workspace_id
     AND COALESCE(ct.last_interaction_at, ct.last_seen_at) >= v_from
     AND (v_mode IS NULL OR ic.provider_mode = v_mode)
     AND (p_connection_id IS NULL OR ic.id = p_connection_id);

  -- Active automation rules count
  SELECT pg_catalog.count(*)::INTEGER
    INTO v_active_rules
    FROM public.automation_rules ar
    JOIN public.instagram_connections ic
      ON ic.id = ar.instagram_connection_id
     AND ic.workspace_id = p_workspace_id
   WHERE ar.workspace_id = p_workspace_id
     AND ar.status = 'ACTIVE'
     AND (v_mode IS NULL OR ic.provider_mode = v_mode)
     AND (p_connection_id IS NULL OR ic.id = p_connection_id);

  -- Connected channels matching scope
  SELECT pg_catalog.count(*)::INTEGER
    INTO v_channels
    FROM public.instagram_connections ic
   WHERE ic.workspace_id = p_workspace_id
     AND ic.disconnected_at IS NULL
     AND ic.status <> 'not_connected'
     AND (v_mode IS NULL OR ic.provider_mode = v_mode)
     AND (p_connection_id IS NULL OR ic.id = p_connection_id);

  -- Daily UTC buckets
  WITH days_seq AS (
    SELECT pg_catalog.generate_series(
      pg_catalog.date_trunc('day', v_now AT TIME ZONE 'UTC') - pg_catalog.make_interval(days => v_days - 1),
      pg_catalog.date_trunc('day', v_now AT TIME ZONE 'UTC'),
      INTERVAL '1 day'
    )::date AS day_utc
  ),
  deliv_daily AS (
    SELECT
      (d.created_at AT TIME ZONE 'UTC')::date AS day_utc,
      pg_catalog.count(*)::INTEGER AS triggered,
      pg_catalog.count(*) FILTER (WHERE d.status = 'SENT')::INTEGER AS sent,
      pg_catalog.count(*) FILTER (WHERE d.status IN ('FAILED', 'EXPIRED'))::INTEGER AS failed
    FROM public.instadm_deliveries d
    JOIN public.instagram_connections ic
      ON ic.id = d.connection_id
     AND ic.workspace_id = p_workspace_id
    WHERE d.workspace_id = p_workspace_id
      AND d.created_at >= v_from
      AND (v_mode IS NULL OR ic.provider_mode = v_mode)
      AND (p_connection_id IS NULL OR ic.id = p_connection_id)
    GROUP BY 1
  ),
  click_daily AS (
    SELECT
      (c.clicked_at AT TIME ZONE 'UTC')::date AS day_utc,
      pg_catalog.count(DISTINCT c.visitor_hash)::INTEGER AS clicks
    FROM public.instadm_link_clicks c
    JOIN public.instadm_tracked_links l
      ON l.id = c.link_id
     AND l.workspace_id = p_workspace_id
    JOIN public.automation_rules ar
      ON ar.id = l.rule_id
     AND ar.workspace_id = p_workspace_id
    JOIN public.instagram_connections ic
      ON ic.id = ar.instagram_connection_id
     AND ic.workspace_id = p_workspace_id
    WHERE c.workspace_id = p_workspace_id
      AND c.clicked_at >= v_from
      AND (v_mode IS NULL OR ic.provider_mode = v_mode)
      AND (p_connection_id IS NULL OR ic.id = p_connection_id)
    GROUP BY 1
  )
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      jsonb_build_object(
        'date', pg_catalog.to_char(ds.day_utc, 'YYYY-MM-DD'),
        'triggered', COALESCE(dd.triggered, 0),
        'sent', COALESCE(dd.sent, 0),
        'failed', COALESCE(dd.failed, 0),
        'clicks', COALESCE(cd.clicks, 0)
      )
      ORDER BY ds.day_utc ASC
    ),
    '[]'::jsonb
  )
  INTO v_daily
  FROM days_seq ds
  LEFT JOIN deliv_daily dd ON dd.day_utc = ds.day_utc
  LEFT JOIN click_daily cd ON cd.day_utc = ds.day_utc;

  -- Top performing automations
  WITH deliv_per_rule AS (
    SELECT
      d.rule_id,
      pg_catalog.count(*)::INTEGER AS triggered,
      pg_catalog.count(*) FILTER (WHERE d.status = 'SENT')::INTEGER AS sent,
      pg_catalog.count(*) FILTER (WHERE d.status IN ('FAILED', 'EXPIRED'))::INTEGER AS failed
    FROM public.instadm_deliveries d
    WHERE d.workspace_id = p_workspace_id
      AND d.created_at >= v_from
      AND d.rule_id IS NOT NULL
    GROUP BY d.rule_id
  ),
  clicks_per_rule AS (
    SELECT
      l.rule_id,
      pg_catalog.count(DISTINCT c.visitor_hash)::INTEGER AS clicks
    FROM public.instadm_link_clicks c
    JOIN public.instadm_tracked_links l
      ON l.id = c.link_id
     AND l.workspace_id = p_workspace_id
    WHERE c.workspace_id = p_workspace_id
      AND c.clicked_at >= v_from
    GROUP BY l.rule_id
  ),
  rule_rows AS (
    SELECT
      ar.id,
      ar.name,
      ar.status,
      ar.instagram_connection_id AS channel_id,
      ic.ig_username AS channel_username,
      ar.created_at,
      COALESCE(dpr.triggered, 0)::INTEGER AS triggered,
      COALESCE(dpr.sent, 0)::INTEGER AS sent,
      COALESCE(dpr.failed, 0)::INTEGER AS failed,
      COALESCE(cpr.clicks, 0)::INTEGER AS clicks
    FROM public.automation_rules ar
    JOIN public.instagram_connections ic
      ON ic.id = ar.instagram_connection_id
     AND ic.workspace_id = p_workspace_id
    LEFT JOIN deliv_per_rule dpr ON dpr.rule_id = ar.id
    LEFT JOIN clicks_per_rule cpr ON cpr.rule_id = ar.id
    WHERE ar.workspace_id = p_workspace_id
      AND (v_mode IS NULL OR ic.provider_mode = v_mode)
      AND (p_connection_id IS NULL OR ic.id = p_connection_id)
    ORDER BY COALESCE(dpr.sent, 0) DESC, COALESCE(cpr.clicks, 0) DESC, COALESCE(dpr.triggered, 0) DESC, ar.created_at DESC
    LIMIT 10
  )
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      jsonb_build_object(
        'id', rr.id,
        'name', rr.name,
        'status', rr.status,
        'channelId', rr.channel_id,
        'channelUsername', rr.channel_username,
        'triggered', rr.triggered,
        'sent', rr.sent,
        'failed', rr.failed,
        'clicks', rr.clicks
      )
      ORDER BY rr.sent DESC, rr.clicks DESC, rr.triggered DESC, rr.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_top_automations
  FROM rule_rows rr;

  -- Top tracked links leaderboard
  WITH clicks_per_link AS (
    SELECT
      c.link_id,
      pg_catalog.count(DISTINCT c.visitor_hash)::INTEGER AS unique_clicks,
      pg_catalog.count(*)::INTEGER AS total_clicks
    FROM public.instadm_link_clicks c
    WHERE c.workspace_id = p_workspace_id
      AND c.clicked_at >= v_from
    GROUP BY c.link_id
  ),
  link_rows AS (
    SELECT
      l.id,
      l.slug,
      l.label,
      l.destination_url,
      l.rule_id,
      ar.name AS rule_name,
      l.created_at,
      COALESCE(cpl.unique_clicks, 0)::INTEGER AS unique_clicks,
      COALESCE(cpl.total_clicks, 0)::INTEGER AS total_clicks
    FROM public.instadm_tracked_links l
    JOIN public.automation_rules ar
      ON ar.id = l.rule_id
     AND ar.workspace_id = p_workspace_id
    JOIN public.instagram_connections ic
      ON ic.id = ar.instagram_connection_id
     AND ic.workspace_id = p_workspace_id
    LEFT JOIN clicks_per_link cpl ON cpl.link_id = l.id
    WHERE l.workspace_id = p_workspace_id
      AND (v_mode IS NULL OR ic.provider_mode = v_mode)
      AND (p_connection_id IS NULL OR ic.id = p_connection_id)
    ORDER BY COALESCE(cpl.unique_clicks, 0) DESC, COALESCE(cpl.total_clicks, 0) DESC, l.created_at DESC
    LIMIT 10
  )
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      jsonb_build_object(
        'id', lr.id,
        'slug', lr.slug,
        'label', lr.label,
        'destinationUrl', lr.destination_url,
        'ruleId', lr.rule_id,
        'ruleName', lr.rule_name,
        'uniqueClicks', lr.unique_clicks,
        'totalClicks', lr.total_clicks
      )
      ORDER BY lr.unique_clicks DESC, lr.total_clicks DESC, lr.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_top_links
  FROM link_rows lr;

  RETURN jsonb_build_object(
    'range', jsonb_build_object(
      'days', v_days,
      'fromIso', v_from,
      'toIso', v_now,
      'providerMode', v_mode,
      'connectionId', p_connection_id
    ),
    'totals', jsonb_build_object(
      'triggered', v_triggered,
      'sent', v_sent,
      'failed', v_failed,
      'awaitingAction', v_awaiting_action,
      'outcomeUnknown', v_outcome_unknown,
      'pending', v_pending,
      'skipped', v_skipped,
      'clicks', v_unique_clicks,
      'totalClicks', v_total_clicks,
      'contacts', v_contacts,
      'activeAutomations', v_active_rules,
      'connectedChannels', v_channels
    ),
    'statusBreakdown', jsonb_build_object(
      'sent', v_sent,
      'awaitingAction', v_awaiting_action,
      'outcomeUnknown', v_outcome_unknown,
      'pending', v_pending,
      'failed', v_failed,
      'skipped', v_skipped
    ),
    'daily', v_daily,
    'topAutomations', v_top_automations,
    'topTrackedLinks', v_top_links
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_workspace_analytics_v2(UUID, TEXT, INTEGER, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_workspace_analytics_v2(UUID, TEXT, INTEGER, UUID) TO service_role;

COMMIT;
