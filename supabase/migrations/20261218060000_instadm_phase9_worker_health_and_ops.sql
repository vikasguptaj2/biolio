-- =============================================================================
-- BIOLIO INSTADM PHASE 9 (STAGE 9.3) — QUEUE HEALTH, STALE WORKERS,
-- COOLDOWN VISIBILITY, LATENCY & MAINTENANCE ALERTS
-- File: supabase/migrations/20261218060000_instadm_phase9_worker_health_and_ops.sql
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.instadm_get_queue_health(
  p_actor_user_id UUID,
  p_actor_role_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_inbound JSONB;
  v_outbound JSONB;
  v_workers JSONB;
  v_all_workers JSONB;
  v_webhook JSONB;
  v_unknown_attempts JSONB;
  v_cooldowns JSONB;
  v_attempts_1h JSONB;
  v_control_flags JSONB;
  v_maint_alerts JSONB;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF NOT (
    private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'queues.read')
    OR private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'automation.read')
  ) THEN
    RAISE EXCEPTION 'Queue health read permission is required.' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'ready', pg_catalog.count(*) FILTER (WHERE q.status = 'ready')::INTEGER,
    'delayed', pg_catalog.count(*) FILTER (WHERE q.status = 'delayed')::INTEGER,
    'leased', pg_catalog.count(*) FILTER (WHERE q.status = 'leased')::INTEGER,
    'completed', pg_catalog.count(*) FILTER (WHERE q.status = 'completed')::INTEGER,
    'dead_letter', pg_catalog.count(*) FILTER (WHERE q.status = 'dead_letter')::INTEGER,
    'paused', pg_catalog.count(*) FILTER (WHERE q.status = 'paused')::INTEGER,
    'expired_leases', pg_catalog.count(*) FILTER (WHERE q.status = 'leased' AND q.lease_expires_at <= v_now)::INTEGER,
    'sandbox_pending', pg_catalog.count(*) FILTER (WHERE q.status IN ('ready', 'delayed') AND ev.provider_mode = 'sandbox')::INTEGER,
    'live_pending', pg_catalog.count(*) FILTER (WHERE q.status IN ('ready', 'delayed') AND ev.provider_mode = 'live')::INTEGER,
    'oldest_pending_at', pg_catalog.min(q.available_at) FILTER (WHERE q.status IN ('ready', 'delayed')),
    'oldest_sandbox_pending_at', pg_catalog.min(q.available_at) FILTER (WHERE q.status IN ('ready', 'delayed') AND ev.provider_mode = 'sandbox'),
    'oldest_live_pending_at', pg_catalog.min(q.available_at) FILTER (WHERE q.status IN ('ready', 'delayed') AND ev.provider_mode = 'live')
  )
  INTO v_inbound
  FROM private_integrations.instadm_inbound_queue q
  LEFT JOIN public.instadm_inbound_events ev ON ev.id = q.inbound_event_id;

  SELECT jsonb_build_object(
    'ready', pg_catalog.count(*) FILTER (WHERE q.status = 'ready')::INTEGER,
    'delayed', pg_catalog.count(*) FILTER (WHERE q.status = 'delayed')::INTEGER,
    'leased', pg_catalog.count(*) FILTER (WHERE q.status = 'leased')::INTEGER,
    'completed', pg_catalog.count(*) FILTER (WHERE q.status = 'completed')::INTEGER,
    'dead_letter', pg_catalog.count(*) FILTER (WHERE q.status = 'dead_letter')::INTEGER,
    'outcome_unknown', pg_catalog.count(*) FILTER (WHERE q.status = 'outcome_unknown')::INTEGER,
    'paused', pg_catalog.count(*) FILTER (WHERE q.status = 'paused')::INTEGER,
    'expired_leases', pg_catalog.count(*) FILTER (WHERE q.status = 'leased' AND q.lease_expires_at <= v_now)::INTEGER,
    'sandbox_pending', pg_catalog.count(*) FILTER (WHERE q.status IN ('ready', 'delayed') AND conn.provider_mode = 'sandbox')::INTEGER,
    'live_pending', pg_catalog.count(*) FILTER (WHERE q.status IN ('ready', 'delayed') AND conn.provider_mode = 'live')::INTEGER,
    'oldest_pending_at', pg_catalog.min(q.available_at) FILTER (WHERE q.status IN ('ready', 'delayed')),
    'oldest_sandbox_pending_at', pg_catalog.min(q.available_at) FILTER (WHERE q.status IN ('ready', 'delayed') AND conn.provider_mode = 'sandbox'),
    'oldest_live_pending_at', pg_catalog.min(q.available_at) FILTER (WHERE q.status IN ('ready', 'delayed') AND conn.provider_mode = 'live')
  )
  INTO v_outbound
  FROM private_integrations.instadm_outbound_queue q
  LEFT JOIN public.instagram_connections conn ON conn.id = q.connection_id;

  SELECT COALESCE(pg_catalog.jsonb_agg(jsonb_build_object(
    'worker_id', w.worker_id,
    'queue_name', w.queue_name,
    'status', w.status,
    'last_heartbeat_at', w.last_heartbeat_at,
    'lease_expires_at', w.lease_expires_at,
    'processed_count', w.processed_count
  ) ORDER BY w.last_heartbeat_at DESC), '[]'::JSONB)
  INTO v_workers
  FROM private_integrations.instadm_worker_leases w
  WHERE w.status = 'active' AND w.lease_expires_at > v_now;

  SELECT COALESCE(pg_catalog.jsonb_agg(jsonb_build_object(
    'worker_id', w.worker_id,
    'queue_name', w.queue_name,
    'hostname', w.hostname,
    'status', w.status,
    'started_at', w.started_at,
    'last_heartbeat_at', w.last_heartbeat_at,
    'lease_expires_at', w.lease_expires_at,
    'processed_count', w.processed_count
  ) ORDER BY w.last_heartbeat_at DESC), '[]'::JSONB)
  INTO v_all_workers
  FROM (
    SELECT *
      FROM private_integrations.instadm_worker_leases
     ORDER BY last_heartbeat_at DESC
     LIMIT 25
  ) w;

  SELECT COALESCE(pg_catalog.jsonb_agg(jsonb_build_object(
    'attempt_id', sa.id,
    'workspace_id', sa.workspace_id,
    'delivery_id', sa.delivery_id,
    'action_id', sa.action_id,
    'action_kind', sa.action_kind,
    'provider_mode', sa.provider_mode,
    'provider_error_code', sa.provider_error_code,
    'sanitized_summary', sa.sanitized_summary,
    'reserved_at', sa.reserved_at
  ) ORDER BY sa.reserved_at DESC), '[]'::JSONB)
  INTO v_unknown_attempts
  FROM private_integrations.instadm_send_attempts sa
  WHERE sa.status = 'outcome_unknown';

  SELECT COALESCE(pg_catalog.jsonb_agg(jsonb_build_object(
    'connection_id', c.id,
    'workspace_id', c.workspace_id,
    'ig_username', c.ig_username,
    'provider_mode', c.provider_mode,
    'cooldown_until', c.cooldown_until,
    'cooldown_reason', c.cooldown_reason
  ) ORDER BY c.cooldown_until DESC), '[]'::JSONB)
  INTO v_cooldowns
  FROM public.instagram_connections c
  WHERE c.disconnected_at IS NULL
    AND c.cooldown_until IS NOT NULL
    AND c.cooldown_until > v_now;

  SELECT jsonb_build_object(
    'accepted_1h', pg_catalog.count(*) FILTER (WHERE sa.status IN ('provider_accepted', 'reconciled_accepted'))::INTEGER,
    'failed_1h', pg_catalog.count(*) FILTER (WHERE sa.status = 'definitive_failure')::INTEGER,
    'unknown_1h', pg_catalog.count(*) FILTER (WHERE sa.status = 'outcome_unknown')::INTEGER,
    'avg_dispatch_ms', COALESCE(
      pg_catalog.round(
        pg_catalog.avg(EXTRACT(EPOCH FROM (sa.completed_at - COALESCE(sa.dispatching_at, sa.reserved_at))) * 1000)
        FILTER (WHERE sa.completed_at IS NOT NULL)
      )::INTEGER,
      0
    )
  )
  INTO v_attempts_1h
  FROM private_integrations.instadm_send_attempts sa
  WHERE sa.reserved_at >= v_now - INTERVAL '1 hour';

  SELECT COALESCE(
    pg_catalog.jsonb_object_agg(f.key, f.is_enabled),
    '{}'::JSONB
  )
  INTO v_control_flags
  FROM public.feature_flags f
  WHERE f.key IN (
    'feature.instagram_automation_enabled',
    'feature.instagram_webhook_ingestion_enabled',
    'feature.instadm_sandbox_enabled',
    'killswitch.instadm_global',
    'killswitch.automation_dispatch',
    'killswitch.instagram_webhooks'
  );

  SELECT jsonb_build_object(
    'failing_tasks', pg_catalog.count(*) FILTER (WHERE t.status IN ('failed', 'partial_failure'))::INTEGER,
    'stale_leases', pg_catalog.count(*) FILTER (WHERE t.status = 'running' AND t.lease_expires_at <= v_now)::INTEGER,
    'overdue_tasks', pg_catalog.count(*) FILTER (WHERE t.is_enabled AND t.status <> 'running' AND t.next_eligible_at < v_now - make_interval(secs => t.cadence_seconds * 2))::INTEGER
  )
  INTO v_maint_alerts
  FROM private_integrations.instadm_maintenance_tasks t;

  SELECT COALESCE(pg_catalog.jsonb_agg(jsonb_build_object(
    'channel_type', ws.channel_type,
    'verified_at', ws.verified_at,
    'last_event_at', ws.last_event_at
  )), '[]'::JSONB)
  INTO v_webhook FROM public.instadm_webhook_status ws;

  RETURN jsonb_build_object(
    'observed_at', v_now,
    'inbound_queue', v_inbound,
    'outbound_queue', v_outbound,
    'active_workers', v_workers,
    'all_workers', v_all_workers,
    'unknown_outcome_attempts', v_unknown_attempts,
    'cooldown_connections', v_cooldowns,
    'recent_attempts_1h', v_attempts_1h,
    'control_flags', v_control_flags,
    'maintenance_alerts', v_maint_alerts,
    'webhook_status', v_webhook
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_queue_health(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_queue_health(UUID, TEXT) TO service_role;

COMMIT;
