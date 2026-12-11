SET LOCAL lock_timeout = '5s';

CREATE TABLE discharge_cancellation_events (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    discharge_case_id uuid NOT NULL REFERENCES discharge_cases(id) ON DELETE RESTRICT,
    admission_case_id uuid NOT NULL REFERENCES admission_cases(id) ON DELETE RESTRICT,
    patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
    cancelled_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    cancelled_at timestamptz NOT NULL,
    reason text CHECK (char_length(reason) <= 240),
    revision bigint NOT NULL CHECK (revision > 0),
    UNIQUE (discharge_case_id, revision),
    UNIQUE (discharge_case_id, cancelled_at)
);

CREATE FUNCTION discharge_cancellation_event_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM discharge_cases d
        JOIN admission_cases a ON (a.facility_id, a.id, a.patient_id) = (d.facility_id, d.admission_case_id, d.patient_id)
        JOIN users u ON (u.facility_id, u.id) = (d.facility_id, NEW.cancelled_by_user_id)
        WHERE (d.facility_id, d.id, d.admission_case_id, d.patient_id)
            = (NEW.facility_id, NEW.discharge_case_id, NEW.admission_case_id, NEW.patient_id)
          AND d.status = 'cancelled' AND d.updated_at = NEW.cancelled_at
          AND a.status = 'admitted'
    ) THEN
        RAISE EXCEPTION 'discharge_cancellation_event_scope';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER discharge_cancellation_event_scope
BEFORE INSERT ON discharge_cancellation_events
FOR EACH ROW EXECUTE FUNCTION discharge_cancellation_event_scope();

CREATE FUNCTION discharge_cancellation_event_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'discharge_cancellation_event_immutable';
END $$;

CREATE TRIGGER discharge_cancellation_event_immutable
BEFORE UPDATE OR DELETE OR TRUNCATE ON discharge_cancellation_events
FOR EACH STATEMENT EXECUTE FUNCTION discharge_cancellation_event_immutable();
