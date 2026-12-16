-- One indexed reschedule and one audit append in a single atomic SQL statement.
-- This measures a synthetic storage pattern, excluding API reads and business rules.
\set slot_number random(1, 140000)
WITH moved AS (
    UPDATE public.wal_fixture_appointments
    SET starts_at = starts_at + interval '30 minutes',
        ends_at = ends_at + interval '30 minutes',
        updated_at = now()
    WHERE facility_id = md5('facility')::uuid
      AND id = md5('appointment-' || :slot_number)::uuid
      AND status = 'scheduled'
    RETURNING facility_id, id, starts_at
)
INSERT INTO public.wal_fixture_audit
    (id, facility_id, actor_user_id, request_id, event_type,
     resource_type, resource_id, metadata, occurred_at)
SELECT md5('event-' || id::text || starts_at::text)::uuid,
       facility_id,
       md5('scheduler-' || :client_id)::uuid,
       md5('request-' || id::text || starts_at::text)::uuid::text,
       'fixture.rescheduled',
       'appointment',
       id,
       '{"status":"scheduled","time_changed":true}'::jsonb,
       now()
FROM moved;
