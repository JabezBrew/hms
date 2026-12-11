-- Explicit local allocations are configuration. Existing wards, admissions and
-- encounters carry no recorded allocation or team and receive no inferred one.
CREATE TABLE ward_clinical_team_allocations (
    facility_id uuid NOT NULL,
    ward_id uuid NOT NULL,
    organization_unit_id uuid NOT NULL,
    configured_by_user_id uuid NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    configured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (facility_id, ward_id, organization_unit_id),
    FOREIGN KEY (facility_id, ward_id) REFERENCES wards(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, organization_unit_id) REFERENCES organization_units(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, configured_by_user_id) REFERENCES users(facility_id, id) ON DELETE RESTRICT
);

CREATE FUNCTION ward_clinical_team_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP IN ('DELETE', 'TRUNCATE') THEN RAISE EXCEPTION 'ward_clinical_team_allocation_retained'; END IF;
    IF TG_OP = 'UPDATE' AND ROW(OLD.facility_id, OLD.ward_id, OLD.organization_unit_id)
       IS DISTINCT FROM ROW(NEW.facility_id, NEW.ward_id, NEW.organization_unit_id) THEN
        RAISE EXCEPTION 'ward_clinical_team_allocation_identity';
    END IF;
    IF NEW.is_active AND NOT EXISTS (
        SELECT 1 FROM organization_units u JOIN wards w ON w.facility_id=u.facility_id
        WHERE u.facility_id=NEW.facility_id AND u.id=NEW.organization_unit_id AND w.id=NEW.ward_id
          AND u.is_active AND u.unit_type IN ('department','clinic','service') AND w.status='active'
        FOR SHARE OF u,w
    ) THEN RAISE EXCEPTION 'ward_clinical_team_allocation_ineligible'; END IF;
    IF TG_OP = 'UPDATE' THEN
        NEW.version := OLD.version + 1;
        NEW.configured_at := clock_timestamp();
    ELSIF NEW.version <> 1 THEN
        RAISE EXCEPTION 'ward_clinical_team_allocation_version';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER ward_clinical_team_allocation_guard
    BEFORE INSERT OR UPDATE OR DELETE ON ward_clinical_team_allocations
    FOR EACH ROW EXECUTE FUNCTION ward_clinical_team_allocation_guard();
CREATE TRIGGER ward_clinical_team_allocation_no_truncate
    BEFORE TRUNCATE ON ward_clinical_team_allocations
    FOR EACH STATEMENT EXECUTE FUNCTION ward_clinical_team_allocation_guard();

CREATE TABLE ward_clinical_team_allocation_commands (
    facility_id uuid NOT NULL,
    request_key_hash bytea NOT NULL CHECK (octet_length(request_key_hash)=32),
    ward_id uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    organization_unit_id uuid NOT NULL,
    payload_digest bytea NOT NULL CHECK (octet_length(payload_digest)=32),
    receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt)='object'),
    recorded_at timestamptz NOT NULL,
    PRIMARY KEY (facility_id, request_key_hash),
    FOREIGN KEY (facility_id, actor_user_id) REFERENCES users(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, ward_id, organization_unit_id)
        REFERENCES ward_clinical_team_allocations(facility_id, ward_id, organization_unit_id) ON DELETE RESTRICT
);
CREATE FUNCTION ward_clinical_team_allocation_command_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'ward_clinical_team_allocation_command_immutable'; END $$;
CREATE TRIGGER ward_clinical_team_allocation_command_immutable
    BEFORE UPDATE OR DELETE ON ward_clinical_team_allocation_commands
    FOR EACH ROW EXECUTE FUNCTION ward_clinical_team_allocation_command_immutable();
CREATE TRIGGER ward_clinical_team_allocation_command_no_truncate
    BEFORE TRUNCATE ON ward_clinical_team_allocation_commands
    FOR EACH STATEMENT EXECUTE FUNCTION ward_clinical_team_allocation_command_immutable();

CREATE TABLE admission_primary_team_changes (
    move_id uuid PRIMARY KEY,
    facility_id uuid NOT NULL,
    admission_case_id uuid NOT NULL,
    patient_id uuid NOT NULL,
    ward_id uuid NOT NULL,
    organization_unit_id uuid NOT NULL,
    placement_revision bigint NOT NULL CHECK (placement_revision > 0),
    snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
    FOREIGN KEY (facility_id, move_id) REFERENCES admission_moves(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, admission_case_id, patient_id) REFERENCES admission_cases(facility_id, id, patient_id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, ward_id, organization_unit_id)
        REFERENCES ward_clinical_team_allocations(facility_id, ward_id, organization_unit_id) ON DELETE RESTRICT,
    UNIQUE (facility_id, admission_case_id, placement_revision)
);

CREATE FUNCTION admission_primary_team_change_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous_team jsonb;
BEGIN
    IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'admission_primary_team_evidence_immutable'; END IF;
    SELECT snapshot->'assigned' INTO previous_team FROM admission_primary_team_changes
        WHERE facility_id=NEW.facility_id AND admission_case_id=NEW.admission_case_id
        ORDER BY placement_revision DESC LIMIT 1;
    IF NOT EXISTS (
        SELECT 1 FROM admission_moves m
        JOIN ward_clinical_team_allocations a ON (a.facility_id,a.ward_id,a.organization_unit_id)=(NEW.facility_id,NEW.ward_id,NEW.organization_unit_id)
        JOIN organization_units u ON (u.facility_id,u.id)=(a.facility_id,a.organization_unit_id)
        WHERE (m.facility_id,m.id,m.admission_case_id,m.patient_id,m.destination_ward_id,m.placement_revision)=
              (NEW.facility_id,NEW.move_id,NEW.admission_case_id,NEW.patient_id,NEW.ward_id,NEW.placement_revision)
          AND m.source_ward_id<>m.destination_ward_id AND a.is_active AND u.is_active
          AND m.detail->'primary_team_change'=NEW.snapshot
          AND NEW.snapshot=jsonb_build_object('previous',previous_team,'assigned',
              jsonb_build_object('unit_id',u.id,'unit_name',u.name))
        FOR SHARE OF a,u
    ) THEN RAISE EXCEPTION 'admission_primary_team_evidence_invalid'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER admission_primary_team_change_guard
    BEFORE INSERT OR UPDATE OR DELETE ON admission_primary_team_changes
    FOR EACH ROW EXECUTE FUNCTION admission_primary_team_change_guard();
CREATE TRIGGER admission_primary_team_change_no_truncate
    BEFORE TRUNCATE ON admission_primary_team_changes
    FOR EACH STATEMENT EXECUTE FUNCTION admission_primary_team_change_guard();

CREATE FUNCTION admission_primary_team_complete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.detail ? 'primary_team_change' AND NOT EXISTS (
        SELECT 1 FROM admission_primary_team_changes t
        WHERE t.facility_id=NEW.facility_id AND t.move_id=NEW.id
          AND t.snapshot=NEW.detail->'primary_team_change'
    ) THEN RAISE EXCEPTION 'admission_primary_team_evidence_incomplete'; END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER admission_primary_team_complete
    AFTER INSERT ON admission_moves DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION admission_primary_team_complete();

-- Preserve the exact 025 shape for prior commands and admit only the paired
-- reviewed team field for new moves with immutable team-change evidence.
CREATE OR REPLACE FUNCTION admission_move_command_complete_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM admission_move_commands c
        WHERE c.facility_id = NEW.facility_id AND c.request_key_hash = NEW.request_key_hash
          AND (c.receipt IS NULL OR c.result_id IS NULL OR NOT EXISTS (
              SELECT 1 FROM admission_moves m
              WHERE m.facility_id = c.facility_id AND m.id = c.result_id
                AND m.patient_id = c.patient_id AND m.admission_case_id = c.admission_case_id
                AND m.actor_user_id = c.actor_user_id AND m.moved_at = c.recorded_at
                AND jsonb_typeof(c.receipt) = 'object'
                AND c.receipt - ARRAY['client_request_id','replayed','recorded_at','reviewed_input','movement'] = '{}'::jsonb
                AND c.receipt->'movement' = m.detail
                AND c.receipt->'replayed' = 'false'::jsonb
                AND (c.receipt->>'recorded_at')::timestamptz = c.recorded_at
                AND c.receipt->>'client_request_id' IS NOT NULL
                AND (c.receipt->>'client_request_id')::uuid <> '00000000-0000-0000-0000-000000000000'::uuid
                AND c.request_key_hash = sha256(uuid_send((c.receipt->>'client_request_id')::uuid))
                AND jsonb_typeof(c.receipt->'reviewed_input') = 'object'
                AND (c.receipt->'reviewed_input') - ARRAY['client_request_id','expected_placement_token','destination_bed_id','expected_destination_token','expected_task_membership_token','task_policy','reason','primary_team_review'] = '{}'::jsonb
                AND c.receipt->'reviewed_input'->>'client_request_id' = c.receipt->>'client_request_id'
                AND c.receipt->'reviewed_input'->>'destination_bed_id' = m.destination_bed_id::text
                AND c.receipt->'reviewed_input'->>'reason' = m.reason
                AND c.receipt->'reviewed_input'->>'task_policy' = 'route_all_clear_assignees'
                AND c.receipt->'reviewed_input'->>'expected_placement_token' ~ '^[0-9a-fA-F]{64}$'
                AND c.receipt->'reviewed_input'->>'expected_destination_token' ~ '^[0-9a-fA-F]{64}$'
                AND c.receipt->'reviewed_input'->>'expected_task_membership_token' ~ '^[0-9a-fA-F]{64}$'
                AND (CASE WHEN m.detail ? 'primary_team_change' THEN
                      jsonb_typeof(c.receipt#>'{reviewed_input,primary_team_review}')='object'
                      AND (c.receipt#>'{reviewed_input,primary_team_review}') - ARRAY['unit_id','expected_token']='{}'::jsonb
                      AND c.receipt#>>'{reviewed_input,primary_team_review,unit_id}'=m.detail#>>'{primary_team_change,assigned,unit_id}'
                      AND c.receipt#>>'{reviewed_input,primary_team_review,expected_token}' ~ '^[0-9a-fA-F]{64}$'
                    ELSE NOT ((c.receipt->'reviewed_input') ? 'primary_team_review') END) IS TRUE
          ))
    ) THEN RAISE EXCEPTION 'admission_move_command_incomplete'; END IF;
    RETURN NULL;
END $$;
