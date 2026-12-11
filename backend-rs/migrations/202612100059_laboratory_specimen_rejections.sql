-- Store only actual recorded rejections. An old rejected row carries no invented
-- actor, time, or reason. Saved results are retained.
CREATE TABLE laboratory_specimen_rejections (
    specimen_id uuid PRIMARY KEY REFERENCES lab_specimens(id) ON DELETE RESTRICT,
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    order_id uuid NOT NULL REFERENCES lab_orders(id) ON DELETE RESTRICT,
    patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
    actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    reason text NOT NULL CHECK (
        char_length(reason) BETWEEN 1 AND 1000 AND octet_length(reason) <= 4000
        AND reason !~ '[[:cntrl:]]'
    ),
    recorded_at timestamptz NOT NULL CHECK (isfinite(recorded_at))
);

CREATE FUNCTION laboratory_specimen_rejection_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME = 'lab_specimens' THEN
        IF NEW.status IS DISTINCT FROM OLD.status AND EXISTS (
            SELECT 1 FROM laboratory_specimen_rejections WHERE specimen_id=OLD.id
        ) THEN
            RAISE EXCEPTION 'laboratory_specimen_rejection_immutable';
        END IF;
        RETURN NEW;
    END IF;
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'laboratory_specimen_rejection_immutable';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM lab_specimens s
        JOIN lab_orders o ON o.id=s.order_id AND o.facility_id=s.facility_id AND o.patient_id=s.patient_id
        JOIN users a ON a.id=NEW.actor_user_id AND a.facility_id=s.facility_id
        WHERE s.id=NEW.specimen_id AND s.facility_id=NEW.facility_id
          AND s.order_id=NEW.order_id AND s.patient_id=NEW.patient_id AND s.status='rejected'
          AND s.updated_at=NEW.recorded_at
    ) THEN
        RAISE EXCEPTION 'laboratory_specimen_rejection_unavailable';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER laboratory_specimen_rejection_evidence_guard
    BEFORE INSERT OR UPDATE OR DELETE ON laboratory_specimen_rejections
    FOR EACH ROW EXECUTE FUNCTION laboratory_specimen_rejection_evidence_guard();
CREATE TRIGGER laboratory_specimen_rejection_truncate_guard
    BEFORE TRUNCATE ON laboratory_specimen_rejections
    FOR EACH STATEMENT EXECUTE FUNCTION laboratory_specimen_rejection_evidence_guard();

CREATE TRIGGER laboratory_specimen_rejection_terminal_guard
    BEFORE UPDATE OF status ON lab_specimens
    FOR EACH ROW EXECUTE FUNCTION laboratory_specimen_rejection_evidence_guard();

CREATE FUNCTION laboratory_specimen_rejection_audit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM audit_events a WHERE a.facility_id=NEW.facility_id
          AND a.actor_user_id=NEW.actor_user_id AND a.resource_type='lab_specimen'
          AND a.resource_id=NEW.specimen_id AND a.event_type='laboratory.specimen.rejected'
          AND a.metadata='{}'::jsonb
    ) THEN
        RAISE EXCEPTION 'laboratory_specimen_rejection_unavailable';
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER laboratory_specimen_rejection_audit_guard
    AFTER INSERT ON laboratory_specimen_rejections DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION laboratory_specimen_rejection_audit_guard();

-- A result and a rejection serialize on the same specimen row even for trusted
-- insert writers. Existing results and updates unrelated to specimen are intact.
CREATE FUNCTION laboratory_result_specimen_rejection_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE disposition text;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.specimen_id IS NOT DISTINCT FROM OLD.specimen_id THEN
        RETURN NEW;
    END IF;
    SELECT status INTO disposition FROM lab_specimens WHERE id=NEW.specimen_id FOR SHARE;
    IF disposition = 'rejected' OR EXISTS (
        SELECT 1 FROM laboratory_specimen_rejections WHERE specimen_id=NEW.specimen_id
    ) THEN
        RAISE EXCEPTION 'laboratory_result_specimen_rejected';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER laboratory_result_specimen_rejection_guard
    BEFORE INSERT OR UPDATE OF specimen_id ON lab_results
    FOR EACH ROW EXECUTE FUNCTION laboratory_result_specimen_rejection_guard();
