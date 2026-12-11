CREATE UNIQUE INDEX consent_grants_facility_patient_identity_idx
    ON consent_grants (facility_id, patient_id, id);

CREATE TABLE patient_consent_commands (
    facility_id uuid NOT NULL,
    patient_id uuid NOT NULL,
    grant_id uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    request_id uuid NOT NULL CHECK (request_id <> '00000000-0000-0000-0000-000000000000'),
    payload_digest bytea NOT NULL CHECK (octet_length(payload_digest) = 32),
    receipt jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (facility_id, actor_user_id, request_id),
    FOREIGN KEY (facility_id, patient_id, grant_id)
        REFERENCES consent_grants (facility_id, patient_id, id) ON DELETE RESTRICT,
    CHECK (jsonb_typeof(receipt) = 'object'),
    CHECK ((receipt->>'request_id') IS NOT DISTINCT FROM request_id::text),
    CHECK ((receipt#>>'{grant,id}') IS NOT DISTINCT FROM grant_id::text)
);

CREATE INDEX patient_consent_commands_grant_idx
    ON patient_consent_commands (facility_id, patient_id, grant_id);

CREATE FUNCTION patient_consent_command_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'patient_consent_command_immutable';
END $$;

CREATE TRIGGER patient_consent_command_immutable
    BEFORE UPDATE OR DELETE ON patient_consent_commands
    FOR EACH ROW EXECUTE FUNCTION patient_consent_command_immutable();

CREATE TRIGGER patient_consent_command_no_truncate
    BEFORE TRUNCATE ON patient_consent_commands
    FOR EACH STATEMENT EXECUTE FUNCTION patient_consent_command_immutable();
