ALTER TABLE patient_handovers
    ALTER COLUMN admission_case_id DROP NOT NULL,
    ALTER COLUMN ward_id DROP NOT NULL,
    ADD COLUMN visit_id uuid REFERENCES visits(id) ON DELETE RESTRICT,
    ADD COLUMN encounter_id uuid REFERENCES encounters(id) ON DELETE RESTRICT,
    ADD CONSTRAINT patient_handover_exact_scope CHECK (
        (admission_case_id IS NOT NULL AND ward_id IS NOT NULL AND visit_id IS NULL AND encounter_id IS NULL)
        OR (admission_case_id IS NULL AND ward_id IS NULL AND visit_id IS NOT NULL AND encounter_id IS NOT NULL)
    );

CREATE INDEX patient_handovers_outpatient_cursor_idx
    ON patient_handovers(facility_id, patient_id, visit_id, encounter_id, created_at DESC, id DESC)
    WHERE encounter_id IS NOT NULL;
CREATE INDEX patient_handovers_bound_encounter_idx ON patient_handovers(encounter_id)
    WHERE encounter_id IS NOT NULL;
CREATE INDEX patient_handovers_bound_visit_idx ON patient_handovers(visit_id)
    WHERE visit_id IS NOT NULL;

CREATE OR REPLACE FUNCTION patient_handover_scope_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF ROW(NEW.facility_id, NEW.patient_id, NEW.admission_case_id, NEW.ward_id, NEW.visit_id, NEW.encounter_id, NEW.author_user_id, NEW.created_at)
       IS DISTINCT FROM ROW(OLD.facility_id, OLD.patient_id, OLD.admission_case_id, OLD.ward_id, OLD.visit_id, OLD.encounter_id, OLD.author_user_id, OLD.created_at) THEN
        RAISE EXCEPTION 'patient_handover_scope_immutable';
    END IF;
    IF OLD.status = 'voided' OR NEW.current_revision <> OLD.current_revision + 1 THEN
        RAISE EXCEPTION 'patient_handover_revision_invalid';
    END IF;
    RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION patient_handover_scope_valid() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.encounter_id IS NULL THEN
        IF EXISTS (
            SELECT 1 FROM admission_cases a
            JOIN patients p ON p.id = a.patient_id AND p.facility_id = a.facility_id
            JOIN wards w ON w.id = a.ward_id AND w.facility_id = a.facility_id
            JOIN users u ON u.id = NEW.author_user_id AND u.facility_id = a.facility_id
            WHERE a.id = NEW.admission_case_id AND a.facility_id = NEW.facility_id
              AND a.patient_id = NEW.patient_id AND a.ward_id = NEW.ward_id
        ) THEN RETURN NEW; END IF;
    ELSIF EXISTS (
        SELECT 1 FROM encounters e
        JOIN visits v ON v.id = e.visit_id AND v.facility_id = e.facility_id AND v.patient_id = e.patient_id
        JOIN patients p ON p.id = e.patient_id AND p.facility_id = e.facility_id
        JOIN users u ON u.id = NEW.author_user_id AND u.facility_id = e.facility_id
        WHERE e.id = NEW.encounter_id AND v.id = NEW.visit_id AND e.facility_id = NEW.facility_id
          AND e.patient_id = NEW.patient_id AND e.encounter_type = 'outpatient'
        FOR SHARE OF e, v, p, u
    ) THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'patient_handover_context_invalid';
END $$;

CREATE FUNCTION outpatient_handover_context_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME = 'encounters' THEN
        IF ROW(NEW.facility_id, NEW.patient_id, NEW.visit_id, NEW.encounter_type)
           IS DISTINCT FROM ROW(OLD.facility_id, OLD.patient_id, OLD.visit_id, OLD.encounter_type)
           AND EXISTS (SELECT 1 FROM patient_handovers WHERE encounter_id = OLD.id) THEN
            RAISE EXCEPTION 'outpatient_handover_context_immutable';
        END IF;
    ELSIF ROW(NEW.facility_id, NEW.patient_id) IS DISTINCT FROM ROW(OLD.facility_id, OLD.patient_id)
          AND EXISTS (SELECT 1 FROM patient_handovers WHERE visit_id = OLD.id) THEN
        RAISE EXCEPTION 'outpatient_handover_context_immutable';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER outpatient_handover_encounter_immutable
    BEFORE UPDATE OF facility_id, patient_id, visit_id, encounter_type ON encounters
    FOR EACH ROW EXECUTE FUNCTION outpatient_handover_context_immutable();
CREATE TRIGGER outpatient_handover_visit_immutable
    BEFORE UPDATE OF facility_id, patient_id ON visits
    FOR EACH ROW EXECUTE FUNCTION outpatient_handover_context_immutable();
