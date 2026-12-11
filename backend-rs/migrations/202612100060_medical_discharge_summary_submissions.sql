SET LOCAL lock_timeout = '5s';

CREATE TABLE medical_discharge_summary_submissions (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    discharge_case_id uuid NOT NULL REFERENCES discharge_cases(id) ON DELETE RESTRICT,
    admission_case_id uuid NOT NULL REFERENCES admission_cases(id) ON DELETE RESTRICT,
    patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
    encounter_id uuid NOT NULL REFERENCES encounters(id) ON DELETE RESTRICT,
    note_id uuid NOT NULL UNIQUE REFERENCES clinical_notes(id) ON DELETE RESTRICT,
    note_version bigint NOT NULL CHECK (note_version > 0),
    template_revision_id uuid NOT NULL REFERENCES clinical_note_template_revisions(id) ON DELETE RESTRICT,
    submitted_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    practitioner_id uuid NOT NULL REFERENCES practitioner_profiles(id) ON DELETE RESTRICT,
    request_hash bytea NOT NULL CHECK (octet_length(request_hash) = 32),
    submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (note_id, note_version) REFERENCES clinical_note_versions(note_id, version) ON DELETE RESTRICT,
    UNIQUE (discharge_case_id, encounter_id),
    UNIQUE (facility_id, submitted_by_user_id, request_hash)
);

-- Retain only case-specific clearance that existed at the cutover. A generic
-- note amendment published later cannot acquire the old clearance semantics.
CREATE TABLE legacy_medical_discharge_summary_evidence (
    facility_id uuid NOT NULL,
    discharge_case_id uuid PRIMARY KEY,
    admission_case_id uuid NOT NULL,
    patient_id uuid NOT NULL,
    scoped_encounter_id uuid,
    scoped_visit_id uuid,
    completed_at timestamptz NOT NULL
);
INSERT INTO legacy_medical_discharge_summary_evidence
SELECT d.facility_id, d.id, d.admission_case_id, d.patient_id,
       COALESCE(d.encounter_id, a.encounter_id), COALESCE(d.visit_id, a.visit_id), evidence.completed_at
FROM discharge_cases d
JOIN admission_cases a ON (a.facility_id,a.patient_id,a.id)=(d.facility_id,d.patient_id,d.admission_case_id)
JOIN LATERAL (
    SELECT max(n.updated_at) AS completed_at
    FROM clinical_notes n
    WHERE n.facility_id=d.facility_id AND n.patient_id=d.patient_id
      AND n.note_type='doctor_note' AND lower(n.title)='discharge summary'
      AND n.status IN ('signed','amended')
      AND (n.encounter_id=COALESCE(d.encounter_id,a.encounter_id)
           OR (COALESCE(d.encounter_id,a.encounter_id) IS NULL AND EXISTS (
                SELECT 1 FROM encounters e WHERE e.facility_id=d.facility_id
                  AND e.id=n.encounter_id AND e.visit_id=COALESCE(d.visit_id,a.visit_id)
           )))
) evidence ON evidence.completed_at IS NOT NULL;

CREATE FUNCTION medical_discharge_summary_submission_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM discharge_cases d
        JOIN admission_cases a ON (a.facility_id,a.patient_id,a.id)=(d.facility_id,d.patient_id,d.admission_case_id)
        JOIN clinical_notes n ON (n.facility_id,n.patient_id,n.encounter_id,n.id)
            = (NEW.facility_id,NEW.patient_id,NEW.encounter_id,NEW.note_id)
        JOIN clinical_note_versions v ON (v.facility_id,v.note_id,v.version)=(n.facility_id,n.id,n.version)
        JOIN practitioner_profiles pp ON (pp.facility_id,pp.id)=(NEW.facility_id,NEW.practitioner_id)
        JOIN staff_profiles sp ON (sp.facility_id,sp.id,sp.user_id)=(pp.facility_id,pp.staff_id,NEW.submitted_by_user_id)
        WHERE (d.facility_id,d.id,d.admission_case_id,d.patient_id)
             = (NEW.facility_id,NEW.discharge_case_id,NEW.admission_case_id,NEW.patient_id)
          AND COALESCE(d.encounter_id,a.encounter_id)=NEW.encounter_id
          AND (d.encounter_id IS NULL OR a.encounter_id IS NULL OR d.encounter_id=a.encounter_id)
          AND d.status='requested' AND a.status='discharge_pending'
          AND n.note_type='doctor_note' AND lower(n.title)='discharge summary'
          AND (n.created_by_user_id,v.created_by_user_id,n.version,n.template_revision_id)
             = (NEW.submitted_by_user_id,NEW.submitted_by_user_id,NEW.note_version,NEW.template_revision_id)
    ) THEN
        RAISE EXCEPTION 'medical_discharge_summary_submission_scope';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER medical_discharge_summary_submission_scope
BEFORE INSERT ON medical_discharge_summary_submissions
FOR EACH ROW EXECUTE FUNCTION medical_discharge_summary_submission_scope();

CREATE TRIGGER medical_discharge_summary_submission_immutable
BEFORE UPDATE OR DELETE OR TRUNCATE ON medical_discharge_summary_submissions
FOR EACH STATEMENT EXECUTE FUNCTION clinical_note_evidence_immutable();
CREATE TRIGGER legacy_medical_discharge_summary_evidence_immutable
BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON legacy_medical_discharge_summary_evidence
FOR EACH STATEMENT EXECUTE FUNCTION clinical_note_evidence_immutable();

CREATE FUNCTION medical_discharge_summary_clearance(
    facility uuid, discharge uuid, admission uuid, patient uuid,
    scoped_encounter uuid, scoped_visit uuid
) RETURNS timestamptz LANGUAGE sql STABLE AS $$
    SELECT COALESCE(
        (SELECT s.submitted_at FROM medical_discharge_summary_submissions s
         WHERE (s.facility_id,s.discharge_case_id,s.admission_case_id,s.patient_id,s.encounter_id)
            = (facility,discharge,admission,patient,scoped_encounter)),
        (SELECT l.completed_at FROM legacy_medical_discharge_summary_evidence l
         WHERE (l.facility_id,l.discharge_case_id,l.admission_case_id,l.patient_id)
            = (facility,discharge,admission,patient)
           AND l.scoped_encounter_id IS NOT DISTINCT FROM scoped_encounter
           AND (scoped_encounter IS NOT NULL OR l.scoped_visit_id IS NOT DISTINCT FROM scoped_visit))
    );
$$;
