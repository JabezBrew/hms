-- Disposable PostgreSQL database only. Feed this file through psql with
-- ON_ERROR_STOP before each mode, then checkpoint outside the timed interval.
-- Fixture keys are deterministic hashes of generated counters, with no input data.
BEGIN;
DROP TABLE IF EXISTS public.wal_fixture_audit, public.wal_fixture_appointments;

-- Selected appointment columns and B-trees from migrations 202605100002,
-- 202605190102 and 202606030008. No foreign tables or extensions required.
CREATE TABLE public.wal_fixture_appointments (
    id uuid NOT NULL,
    facility_id uuid NOT NULL,
    patient_id uuid NOT NULL,
    clinic_id uuid NOT NULL,
    practitioner_user_id uuid NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
    status text NOT NULL,
    created_by_user_id uuid NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL
);

INSERT INTO public.wal_fixture_appointments
SELECT md5('appointment-' || n)::uuid,
       md5('facility')::uuid,
       md5('patient-' || n % 70000)::uuid,
       md5('clinic-' || n % 20)::uuid,
       md5('practitioner-' || n % 200)::uuid,
       slot,
       slot + interval '30 minutes',
       'scheduled',
       md5('scheduler-' || n % 50)::uuid,
       slot - interval '168 hours',
       slot - interval '168 hours'
FROM generate_series(1, 140000) AS series(n)
CROSS JOIN LATERAL (
    SELECT timestamptz '2030-01-01 08:00:00+00'
           + ((n - 1) / 3200) * interval '24 hours'
           + (((n - 1) / 200) % 16) * interval '30 minutes' AS slot
) AS times;

ALTER TABLE public.wal_fixture_appointments ADD PRIMARY KEY (id);
CREATE INDEX ON public.wal_fixture_appointments (facility_id, starts_at, id);
CREATE INDEX ON public.wal_fixture_appointments (facility_id, patient_id, starts_at DESC);
CREATE INDEX ON public.wal_fixture_appointments (facility_id, status, starts_at, id);
CREATE INDEX ON public.wal_fixture_appointments (facility_id, clinic_id, starts_at, id);
CREATE INDEX ON public.wal_fixture_appointments (facility_id, practitioner_user_id, starts_at, id);

-- Foundation audit row and B-trees from 202605100001. Pre-existing rows
-- make appends exercise populated indexes. Omit extension-dependent GIN.
CREATE TABLE public.wal_fixture_audit (
    id uuid NOT NULL,
    facility_id uuid,
    actor_user_id uuid,
    request_id text,
    event_type text NOT NULL,
    resource_type text NOT NULL,
    resource_id uuid,
    metadata jsonb NOT NULL,
    occurred_at timestamptz NOT NULL
);

INSERT INTO public.wal_fixture_audit
SELECT md5('event-' || n)::uuid,
       md5('facility')::uuid,
       md5('scheduler-' || n % 50)::uuid,
       md5('request-' || n)::uuid::text,
       'fixture.scheduled',
       'appointment',
       md5('appointment-' || n)::uuid,
       '{"status":"scheduled"}'::jsonb,
       timestamptz '2025-01-01 08:00:00+00' + n * interval '1 second'
FROM generate_series(1, 60000) AS series(n);

ALTER TABLE public.wal_fixture_audit ADD PRIMARY KEY (id);
CREATE INDEX ON public.wal_fixture_audit (facility_id, occurred_at DESC);
CREATE INDEX ON public.wal_fixture_audit (request_id) WHERE request_id IS NOT NULL;
COMMIT;

VACUUM (FREEZE, ANALYZE) public.wal_fixture_appointments;
VACUUM (FREEZE, ANALYZE) public.wal_fixture_audit;
