-- Retain exact source and booking identity for new checked triage handoffs.
-- Existing triage and appointment rows do not imply a handoff.
CREATE UNIQUE INDEX triage_clinic_handoff_triage_scope_key
    ON triage_queue (facility_id, id, patient_id, visit_id);
CREATE UNIQUE INDEX triage_clinic_handoff_visit_scope_key
    ON visits (facility_id, id, patient_id);
CREATE UNIQUE INDEX triage_clinic_handoff_appointment_scope_key
    ON appointments (facility_id, id, patient_id);

CREATE TABLE triage_clinic_handoffs (
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    triage_id uuid NOT NULL,
    visit_id uuid NOT NULL,
    patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
    appointment_id uuid NOT NULL UNIQUE,
    created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    command_key_hash bytea NOT NULL CHECK (octet_length(command_key_hash) = 32),
    request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (facility_id, triage_id),
    UNIQUE (facility_id, command_key_hash),
    FOREIGN KEY (facility_id, triage_id, patient_id, visit_id)
        REFERENCES triage_queue(facility_id, id, patient_id, visit_id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, visit_id, patient_id)
        REFERENCES visits(facility_id, id, patient_id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, appointment_id, patient_id)
        REFERENCES appointments(facility_id, id, patient_id) ON DELETE RESTRICT
);

CREATE INDEX triage_clinic_handoffs_visit_idx ON triage_clinic_handoffs (visit_id);
CREATE INDEX triage_clinic_handoffs_patient_idx ON triage_clinic_handoffs (patient_id);
CREATE INDEX triage_clinic_handoffs_actor_idx ON triage_clinic_handoffs (created_by_user_id);

CREATE FUNCTION guard_triage_clinic_handoff() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'triage_clinic_handoff_immutable';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM patients
        WHERE id = NEW.patient_id AND facility_id = NEW.facility_id
          AND record_status = 'registered' AND vital_status <> 'deceased'
        FOR SHARE
    ) OR NOT EXISTS (
        SELECT 1 FROM users
        WHERE id = NEW.created_by_user_id AND facility_id = NEW.facility_id AND is_active
        FOR SHARE
    ) OR NOT EXISTS (
        SELECT 1 FROM triage_queue
        WHERE id = NEW.triage_id AND facility_id = NEW.facility_id
          AND patient_id = NEW.patient_id AND visit_id = NEW.visit_id AND status = 'completed'
        FOR SHARE
    ) OR NOT EXISTS (
        SELECT 1 FROM visits
        WHERE id = NEW.visit_id AND facility_id = NEW.facility_id AND patient_id = NEW.patient_id
          AND status IN ('in_triage', 'triaged')
        FOR SHARE
    ) OR NOT EXISTS (
        SELECT 1 FROM appointments
        WHERE id = NEW.appointment_id AND facility_id = NEW.facility_id AND patient_id = NEW.patient_id
          AND created_by_user_id = NEW.created_by_user_id AND status = 'scheduled'
        FOR SHARE
    ) THEN
        RAISE EXCEPTION 'triage_clinic_handoff_source_invalid' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER triage_clinic_handoff_guard
    BEFORE INSERT OR UPDATE OR DELETE ON triage_clinic_handoffs
    FOR EACH ROW EXECUTE FUNCTION guard_triage_clinic_handoff();
