ALTER TABLE insurance_providers
    ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0);
ALTER TABLE insurance_plans
    ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0);
ALTER TABLE patient_insurances
    ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0);

CREATE TABLE insurance_record_changes (
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    recorded_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    client_request_id uuid NOT NULL,
    record_kind text NOT NULL CHECK (record_kind IN ('provider', 'plan', 'patient_policy')),
    record_id uuid NOT NULL,
    patient_id uuid REFERENCES patients(id) ON DELETE RESTRICT,
    reviewed_input jsonb NOT NULL CHECK (jsonb_typeof(reviewed_input) = 'object'),
    prior_record jsonb CHECK (prior_record IS NULL OR jsonb_typeof(prior_record) = 'object'),
    result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (facility_id, recorded_by_user_id, client_request_id),
    CHECK ((record_kind = 'patient_policy') = (patient_id IS NOT NULL))
);
