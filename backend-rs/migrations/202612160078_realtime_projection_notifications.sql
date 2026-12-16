-- Wake the bounded projection sampler only after the writer commits.
-- LISTEN is database-wide. The only row value allowed on this channel is
-- the facility UUID. The API still reads the authorized projection itself.
CREATE FUNCTION public.hms_realtime_notify_v2() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
    event_key text;
    entity_kind text;
    changed_field text;
    scopes uuid[];
    scope uuid;
BEGIN
    CASE TG_TABLE_NAME
        WHEN 'dashboard_snapshots' THEN
            event_key := 'dashboard.projection_freshness';
            entity_kind := 'dashboard_projection';
            changed_field := 'generated_at';
        WHEN 'notifications' THEN
            event_key := 'notifications.summary_updated';
            entity_kind := 'notification_summary';
            changed_field := 'unread';
        WHEN 'wards', 'admission_cases' THEN
            event_key := 'ward_board.projection_freshness';
            entity_kind := 'ward_board_projection';
            changed_field := 'placement_revision';
        WHEN 'nursing_tasks' THEN
            event_key := 'ward_board.task_state_changed';
            entity_kind := 'ward_board_task';
            changed_field := 'status';
        WHEN 'lab_orders' THEN
            event_key := 'laboratory.order_status_summary_updated';
            entity_kind := 'laboratory_order_summary';
            changed_field := 'status';
    END CASE;

    IF TG_OP = 'DELETE' THEN
        scopes := ARRAY[OLD.facility_id];
    ELSIF TG_OP = 'UPDATE' AND OLD.facility_id IS DISTINCT FROM NEW.facility_id THEN
        scopes := ARRAY[OLD.facility_id, NEW.facility_id];
    ELSE
        scopes := ARRAY[NEW.facility_id];
    END IF;

    -- Identical payloads fold into one notification per transaction,
    -- projection kind and facility, including during bulk writes. XIDs are
    -- wake identifiers, not commit order or versions to replay to clients.
    FOREACH scope IN ARRAY scopes LOOP
        PERFORM pg_notify('hms_realtime_v2', json_build_object(
            'event_type', event_key,
            'facility_id', scope,
            'entity_type', entity_kind,
            'entity_id', scope,
            'version', pg_current_xact_id()::text::bigint,
            'changed_fields', ARRAY[changed_field],
            'occurred_at', to_char(transaction_timestamp() AT TIME ZONE 'UTC',
                                   'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
        )::text);
    END LOOP;
    RETURN NULL;
END;
$$;

CREATE TRIGGER hms_realtime_notify_v2
AFTER INSERT OR UPDATE OR DELETE ON public.dashboard_snapshots
FOR EACH ROW EXECUTE FUNCTION public.hms_realtime_notify_v2();

CREATE TRIGGER hms_realtime_notify_v2
AFTER INSERT OR UPDATE OR DELETE ON public.notifications
FOR EACH ROW EXECUTE FUNCTION public.hms_realtime_notify_v2();

CREATE TRIGGER hms_realtime_notify_v2
AFTER INSERT OR UPDATE OR DELETE ON public.wards
FOR EACH ROW EXECUTE FUNCTION public.hms_realtime_notify_v2();

CREATE TRIGGER hms_realtime_notify_v2
AFTER INSERT OR UPDATE OR DELETE ON public.admission_cases
FOR EACH ROW EXECUTE FUNCTION public.hms_realtime_notify_v2();

CREATE TRIGGER hms_realtime_notify_v2
AFTER INSERT OR UPDATE OR DELETE ON public.nursing_tasks
FOR EACH ROW EXECUTE FUNCTION public.hms_realtime_notify_v2();

CREATE TRIGGER hms_realtime_notify_v2
AFTER INSERT OR UPDATE OR DELETE ON public.lab_orders
FOR EACH ROW EXECUTE FUNCTION public.hms_realtime_notify_v2();
