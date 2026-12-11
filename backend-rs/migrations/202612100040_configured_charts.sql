-- Configurable charts are independent of existing scalar chart entries.
CREATE UNIQUE INDEX configured_chart_encounter_scope_key ON encounters (facility_id, id, patient_id);

CREATE TABLE configured_chart_templates (
    facility_id uuid NOT NULL REFERENCES facilities(id),
    id uuid NOT NULL,
    current_version integer NOT NULL CHECK (current_version > 0),
    published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (facility_id, id)
);

CREATE INDEX configured_chart_templates_page_idx
    ON configured_chart_templates (facility_id, published_at DESC, id DESC);

CREATE TABLE configured_chart_template_versions (
    facility_id uuid NOT NULL,
    template_id uuid NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    scope text NOT NULL CHECK (scope IN ('patient', 'encounter', 'admission')),
    active boolean NOT NULL,
    schema jsonb NOT NULL CHECK (jsonb_typeof(schema) = 'object'),
    published_at timestamptz NOT NULL,
    published_by uuid NOT NULL REFERENCES users(id),
    client_request_id uuid NOT NULL,
    PRIMARY KEY (facility_id, template_id, version),
    UNIQUE (facility_id, template_id, version, scope),
    UNIQUE (facility_id, published_by, client_request_id),
    FOREIGN KEY (facility_id, template_id) REFERENCES configured_chart_templates (facility_id, id)
);

ALTER TABLE configured_chart_templates ADD CONSTRAINT configured_chart_current_version_fk
    FOREIGN KEY (facility_id, id, current_version)
    REFERENCES configured_chart_template_versions (facility_id, template_id, version)
    DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE configured_chart_assignments (
    facility_id uuid NOT NULL,
    id uuid NOT NULL,
    patient_id uuid NOT NULL,
    template_id uuid NOT NULL,
    template_version integer NOT NULL,
    scope text NOT NULL,
    encounter_id uuid,
    admission_id uuid,
    status text NOT NULL CHECK (status IN ('active', 'paused', 'completed', 'discontinued')),
    version integer NOT NULL CHECK (version > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    created_by uuid NOT NULL REFERENCES users(id),
    PRIMARY KEY (facility_id, id),
    UNIQUE (facility_id, id, patient_id),
    FOREIGN KEY (facility_id, patient_id) REFERENCES patients (facility_id, id),
    FOREIGN KEY (facility_id, template_id, template_version, scope)
        REFERENCES configured_chart_template_versions (facility_id, template_id, version, scope),
    FOREIGN KEY (facility_id, encounter_id, patient_id) REFERENCES encounters (facility_id, id, patient_id),
    FOREIGN KEY (facility_id, admission_id, patient_id) REFERENCES admission_cases (facility_id, id, patient_id),
    CHECK (
        (scope = 'patient' AND encounter_id IS NULL AND admission_id IS NULL) OR
        (scope = 'encounter' AND encounter_id IS NOT NULL AND admission_id IS NULL) OR
        (scope = 'admission' AND encounter_id IS NULL AND admission_id IS NOT NULL)
    )
);

CREATE INDEX configured_chart_assignments_patient_page_idx
    ON configured_chart_assignments (facility_id, patient_id, created_at DESC, id DESC);
CREATE INDEX configured_chart_assignments_encounter_page_idx
    ON configured_chart_assignments (facility_id, patient_id, encounter_id, created_at DESC, id DESC)
    WHERE encounter_id IS NOT NULL;
CREATE INDEX configured_chart_assignments_admission_page_idx
    ON configured_chart_assignments (facility_id, patient_id, admission_id, created_at DESC, id DESC)
    WHERE admission_id IS NOT NULL;

CREATE TABLE configured_chart_assignment_changes (
    facility_id uuid NOT NULL,
    client_request_id uuid NOT NULL,
    patient_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    expected_version integer NOT NULL CHECK (expected_version > 0),
    status text NOT NULL CHECK (status IN ('active', 'paused', 'completed', 'discontinued')),
    changed_by uuid NOT NULL REFERENCES users(id),
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (facility_id, client_request_id),
    FOREIGN KEY (facility_id, assignment_id, patient_id)
        REFERENCES configured_chart_assignments (facility_id, id, patient_id)
);

CREATE TABLE configured_chart_observations (
    facility_id uuid NOT NULL,
    id uuid NOT NULL,
    patient_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    assignment_version integer NOT NULL CHECK (assignment_version > 0),
    measured_at timestamptz NOT NULL,
    observation_values jsonb NOT NULL CHECK (jsonb_typeof(observation_values) = 'object'),
    critical_fields text[] NOT NULL,
    recorded_by uuid NOT NULL REFERENCES users(id),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (facility_id, id),
    FOREIGN KEY (facility_id, assignment_id, patient_id)
        REFERENCES configured_chart_assignments (facility_id, id, patient_id)
);

CREATE INDEX configured_chart_observations_assignment_page_idx
    ON configured_chart_observations (facility_id, patient_id, assignment_id, measured_at DESC, id DESC);
