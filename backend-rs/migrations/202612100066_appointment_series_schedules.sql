-- Facility opt-in binds one separately configured scheduler identity. Absence is disabled.
CREATE TABLE appointment_series_automation (
    facility_id uuid PRIMARY KEY REFERENCES facilities(id) ON DELETE RESTRICT,
    version bigint NOT NULL CHECK (version > 0),
    enabled boolean NOT NULL,
    service_identity_id uuid NOT NULL,
    updated_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- A grant can authorize this exact reviewed plan only.
CREATE TABLE appointment_series_schedules (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
    clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
    service_id uuid NOT NULL REFERENCES appointment_types(id) ON DELETE RESTRICT,
    reviewed_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    request_key_hash bytea NOT NULL CHECK (octet_length(request_key_hash) = 32),
    plan_digest bytea NOT NULL CHECK (octet_length(plan_digest) = 32),
    occurrences jsonb NOT NULL CHECK (
        jsonb_typeof(occurrences) = 'array' AND jsonb_array_length(occurrences) BETWEEN 2 AND 50
    ),
    reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    execute_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    state text NOT NULL DEFAULT 'staged' CHECK (state IN ('staged', 'cancelled', 'blocked', 'booked')),
    decided_at timestamptz,
    next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    failure_code text CHECK (failure_code IN (
        'authority_stale', 'execution_expired', 'slot_unavailable', 'request_conflict', 'storage_failed'
    )),
    service_identity_id uuid NOT NULL,
    publication_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    booking_series_id uuid UNIQUE REFERENCES appointment_series(id) ON DELETE RESTRICT,
    UNIQUE (facility_id, reviewed_by_user_id, request_key_hash),
    UNIQUE (id, facility_id, plan_digest, service_identity_id),
    CHECK (reviewed_at < execute_at AND execute_at < expires_at),
    CHECK (reviewed_at <= decided_at),
    CHECK (
        (state = 'staged' AND decided_at IS NULL AND failure_code IS NULL AND booking_series_id IS NULL)
        OR (state = 'cancelled' AND decided_at IS NOT NULL AND failure_code IS NULL AND booking_series_id IS NULL)
        OR (state = 'blocked' AND decided_at IS NOT NULL AND failure_code IS NOT NULL AND booking_series_id IS NULL)
        OR (state = 'booked' AND decided_at IS NOT NULL AND failure_code IS NULL AND booking_series_id IS NOT NULL)
    )
);

CREATE TABLE appointment_series_schedule_grants (
    schedule_id uuid PRIMARY KEY,
    facility_id uuid NOT NULL,
    plan_digest bytea NOT NULL,
    granted_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    reviewer_permission_version bigint NOT NULL CHECK (reviewer_permission_version >= 0),
    automation_version bigint NOT NULL CHECK (automation_version > 0),
    service_identity_id uuid NOT NULL,
    deployment_profile text NOT NULL CHECK (deployment_profile <> ''),
    network_policy_version bigint NOT NULL CHECK (network_policy_version > 0),
    granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    revoked_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
    FOREIGN KEY (schedule_id, facility_id, plan_digest, service_identity_id)
        REFERENCES appointment_series_schedules(id, facility_id, plan_digest, service_identity_id) ON DELETE RESTRICT,
    CHECK (granted_at < expires_at),
    CHECK ((revoked_at IS NULL) = (revoked_by_user_id IS NULL)),
    CHECK (granted_at <= revoked_at)
);

CREATE INDEX appointment_series_schedules_due_idx
    ON appointment_series_schedules(service_identity_id, GREATEST(execute_at,next_attempt_at), id) WHERE state = 'staged';

CREATE INDEX appointment_series_schedules_reviewer_idx
    ON appointment_series_schedules(facility_id,reviewed_by_user_id,patient_id,reviewed_at DESC,id DESC);


-- Stored intent is normalized by an authorized producer before hashing. Every
-- value affecting execution is included, while the outer request UUID is hashed
-- separately for exact same-reviewer command replay.
CREATE FUNCTION appointment_series_schedule_digest(plan appointment_series_schedules)
RETURNS bytea LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT sha256(convert_to(jsonb_build_array(
        plan.facility_id, plan.patient_id, plan.clinic_id, plan.service_id,
        plan.reviewed_by_user_id, plan.service_identity_id, extract(epoch FROM plan.execute_at),
        extract(epoch FROM plan.expires_at), plan.occurrences
    )::text, 'UTF8'))
$$;

CREATE FUNCTION appointment_series_schedule_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    grant_expires_at timestamptz;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'appointment_series_schedule_retained';
    ELSIF TG_OP = 'INSERT' THEN
        NEW.plan_digest := appointment_series_schedule_digest(NEW);
        IF NEW.state <> 'staged' OR NEW.reviewed_at > clock_timestamp() OR NEW.attempts <> 0
            OR NOT EXISTS (SELECT 1 FROM patients p WHERE p.id=NEW.patient_id AND p.facility_id=NEW.facility_id)
            OR NOT EXISTS (SELECT 1 FROM clinics c WHERE c.id=NEW.clinic_id AND c.facility_id=NEW.facility_id)
            OR NOT EXISTS (SELECT 1 FROM appointment_types t WHERE t.id=NEW.service_id AND t.facility_id=NEW.facility_id)
            OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id=NEW.reviewed_by_user_id AND u.facility_id=NEW.facility_id)
        THEN
            RAISE EXCEPTION 'appointment_series_schedule_scope';
        END IF;

        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(NEW.occurrences) element
            WHERE jsonb_typeof(element) IS DISTINCT FROM 'object'
               OR NOT (element ?& ARRAY['session_id', 'practitioner_user_id', 'starts_at', 'ends_at'])
               OR element - ARRAY['session_id', 'practitioner_user_id', 'starts_at', 'ends_at'] <> '{}'::jsonb
               OR (element->>'starts_at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$'
               OR (element->>'ends_at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$'
        ) OR EXISTS (
            SELECT 1
            FROM (
                SELECT (element->>'session_id')::uuid AS session_id,
                       (element->>'practitioner_user_id')::uuid AS practitioner_user_id,
                       (element->>'starts_at')::timestamptz AS starts_at,
                       (element->>'ends_at')::timestamptz AS ends_at,
                       lag((element->>'ends_at')::timestamptz) OVER (ORDER BY ordinal) AS previous_end
                FROM jsonb_array_elements(NEW.occurrences) WITH ORDINALITY item(element, ordinal)
            ) slot
            LEFT JOIN clinic_sessions s ON s.id=slot.session_id AND s.facility_id=NEW.facility_id
                AND s.clinic_id=NEW.clinic_id AND s.is_active
            WHERE s.id IS NULL OR s.practitioner_user_id IS DISTINCT FROM slot.practitioner_user_id
               OR slot.starts_at IS NULL OR slot.ends_at IS NULL
               OR slot.starts_at < NEW.expires_at
               OR slot.starts_at >= slot.ends_at
               OR slot.starts_at < slot.previous_end
               OR slot.starts_at < s.starts_at OR slot.ends_at > s.ends_at
               OR NOT (
                   (s.mode='capacity_block' AND (slot.starts_at,slot.ends_at)=(s.starts_at,s.ends_at))
                   OR (s.mode='fixed_slot'
                       AND mod(extract(epoch FROM slot.starts_at-s.starts_at),
                           NULLIF(COALESCE(s.slot_minutes,30)::numeric * 60,0))=0
                       AND slot.ends_at=LEAST(s.ends_at,
                           slot.starts_at+make_interval(mins => COALESCE(s.slot_minutes,30))))
               )
               OR slot.ends_at > NEW.reviewed_at + interval '4320 hours'
        ) THEN
            RAISE EXCEPTION 'appointment_series_schedule_slots_invalid';
        END IF;
        RETURN NEW;
    END IF;

    IF OLD.state <> 'staged' OR NEW.decided_at > clock_timestamp()
        OR (NEW.state='staged' AND (NEW.attempts<>OLD.attempts+1 OR NEW.next_attempt_at<=OLD.next_attempt_at))
        OR (NEW.state<>'staged' AND (NEW.attempts,NEW.next_attempt_at) IS DISTINCT FROM (OLD.attempts,OLD.next_attempt_at))
        OR (to_jsonb(NEW) - ARRAY['state','decided_at','failure_code','booking_series_id','attempts','next_attempt_at'])
            IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['state','decided_at','failure_code','booking_series_id','attempts','next_attempt_at'])
    THEN
        RAISE EXCEPTION 'appointment_series_schedule_retained';
    END IF;

    IF NEW.state = 'booked' THEN
        -- The future publisher additionally retains current authority and
        -- locks the schedule before the grant. This is a receipt backstop.
        SELECT expires_at INTO grant_expires_at
        FROM appointment_series_schedule_grants g
        WHERE g.schedule_id=NEW.id AND g.facility_id=NEW.facility_id AND g.plan_digest=NEW.plan_digest
            AND g.revoked_at IS NULL
            AND EXISTS (SELECT 1 FROM appointment_series_automation a WHERE a.facility_id=g.facility_id
                AND a.enabled AND a.version=g.automation_version AND a.service_identity_id=g.service_identity_id)
        FOR SHARE;
        IF grant_expires_at IS NULL OR clock_timestamp() < NEW.execute_at
            OR clock_timestamp() >= LEAST(grant_expires_at, NEW.expires_at)
            OR NOT EXISTS (
                SELECT 1 FROM appointment_series s
                WHERE s.id=NEW.booking_series_id AND s.facility_id=NEW.facility_id
                    AND s.patient_id=NEW.patient_id AND s.clinic_id=NEW.clinic_id
                    AND s.service_id=NEW.service_id AND s.created_by_user_id=NEW.reviewed_by_user_id
                    AND s.request_key_hash=encode(sha256(uuid_send(NEW.publication_id)), 'hex')
                    AND s.occurrence_count=jsonb_array_length(NEW.occurrences)
            ) OR EXISTS (
                SELECT 1 FROM jsonb_to_recordset(NEW.occurrences)
                    AS slot(session_id uuid, practitioner_user_id uuid, starts_at timestamptz, ends_at timestamptz)
                WHERE NOT EXISTS (
                    SELECT 1 FROM appointments a
                    WHERE a.facility_id=NEW.facility_id AND a.series_id=NEW.booking_series_id
                        AND a.patient_id=NEW.patient_id AND a.clinic_id=NEW.clinic_id
                        AND a.appointment_type_id=NEW.service_id AND a.clinic_session_id=slot.session_id
                        AND a.starts_at=slot.starts_at AND a.ends_at=slot.ends_at
                        AND a.practitioner_user_id IS NOT DISTINCT FROM slot.practitioner_user_id
                        AND a.status='scheduled' AND a.overbook_reason IS NULL
                )
            ) OR (
                SELECT count(*) FROM appointments a
                WHERE a.facility_id=NEW.facility_id AND a.series_id=NEW.booking_series_id
            ) <> jsonb_array_length(NEW.occurrences)
        THEN
            RAISE EXCEPTION 'appointment_series_schedule_receipt_unavailable';
        END IF;
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER appointment_series_schedule_retention
BEFORE INSERT OR UPDATE OR DELETE ON appointment_series_schedules
FOR EACH ROW EXECUTE FUNCTION appointment_series_schedule_guard();

CREATE FUNCTION appointment_series_schedule_grant_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'appointment_series_schedule_grant_retained';
    ELSIF TG_OP = 'INSERT' THEN
        IF NEW.revoked_at IS NOT NULL OR NEW.granted_at > clock_timestamp() OR NOT EXISTS (
            SELECT 1 FROM appointment_series_schedules p
            JOIN users u ON u.id=NEW.granted_by_user_id AND u.facility_id=p.facility_id AND u.is_active
            WHERE p.id=NEW.schedule_id AND p.facility_id=NEW.facility_id AND p.plan_digest=NEW.plan_digest
                AND p.state='staged' AND p.reviewed_at<=NEW.granted_at AND NEW.granted_at<p.execute_at
                AND p.execute_at<NEW.expires_at AND NEW.expires_at<=p.expires_at
                AND p.reviewed_by_user_id=u.id AND u.permission_version=NEW.reviewer_permission_version
                AND EXISTS (SELECT 1 FROM appointment_series_automation a WHERE a.facility_id=p.facility_id
                    AND a.enabled AND a.version=NEW.automation_version AND a.service_identity_id=NEW.service_identity_id)
            FOR SHARE OF p, u
        ) THEN
            RAISE EXCEPTION 'appointment_series_schedule_grant_scope';
        END IF;
    ELSIF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at > clock_timestamp()
        OR (to_jsonb(NEW) - ARRAY['revoked_at','revoked_by_user_id'])
            IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['revoked_at','revoked_by_user_id'])
        OR NOT EXISTS (
            SELECT 1 FROM users u
            WHERE u.id=NEW.revoked_by_user_id AND u.facility_id=NEW.facility_id AND u.is_active
        )
    THEN
        RAISE EXCEPTION 'appointment_series_schedule_grant_retained';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER appointment_series_schedule_grant_retention
BEFORE INSERT OR UPDATE OR DELETE ON appointment_series_schedule_grants
FOR EACH ROW EXECUTE FUNCTION appointment_series_schedule_grant_guard();
