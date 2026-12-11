-- Existing test estimates are unknown. No sample or historical order is changed.
ALTER TABLE lab_tests ADD COLUMN turnaround_hours integer
    CONSTRAINT laboratory_turnaround_hours_positive CHECK(turnaround_hours > 0);

CREATE INDEX laboratory_panel_code_claim_idx
    ON lab_panels(facility_id,(laboratory_test_code_key(code) COLLATE "C"));
CREATE FUNCTION laboratory_panel_code_claim_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE key text;
BEGIN
    key := laboratory_test_code_key(NEW.code);
    PERFORM laboratory_catalog_code_gate('panel',NEW.facility_id,key);
    IF EXISTS(SELECT 1 FROM lab_panels WHERE facility_id=NEW.facility_id AND id<>NEW.id
        AND laboratory_test_code_key(code) COLLATE "C"=key COLLATE "C") THEN
        RAISE EXCEPTION 'laboratory_panel_code_conflict';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER laboratory_panel_code_claim BEFORE INSERT ON lab_panels
    FOR EACH ROW EXECUTE FUNCTION laboratory_panel_code_claim_guard();

CREATE FUNCTION laboratory_catalog_configuration_state(facility uuid, target uuid, kind text)
RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT CASE kind WHEN 'panel' THEN (
   SELECT jsonb_build_object('kind','panel','definition',jsonb_build_object(
     'id',id,'code',code,'name',name,'is_active',is_active,'is_system_default',is_system_default,
     'is_facility_modified',is_facility_modified,'version',version::text,
     'membership_generation',membership_generation::text,'updated_at',updated_at,'catalog_changed_at',catalog_changed_at))
   FROM lab_panels WHERE id=target AND facility_id=facility)
 WHEN 'test_turnaround' THEN (
   SELECT jsonb_build_object('kind','test_turnaround','definition',jsonb_build_object(
     'id',id,'code',code,'name',name,'is_system_default',is_system_default,
     'is_facility_modified',is_facility_modified,'version',version::text,
     'turnaround_hours',turnaround_hours,'catalog_changed_at',catalog_changed_at))
   FROM lab_tests WHERE id=target AND facility_id=facility)
 END
$$;

CREATE TABLE laboratory_catalog_configuration_commands (
    id uuid NOT NULL UNIQUE,
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    panel_id uuid REFERENCES lab_panels(id) ON DELETE RESTRICT,
    test_id uuid REFERENCES lab_tests(id) ON DELETE RESTRICT,
    request_key_hash bytea NOT NULL CHECK(octet_length(request_key_hash)=32),
    payload_digest bytea NOT NULL CHECK(octet_length(payload_digest)=32),
    recorded_at timestamptz NOT NULL CHECK(isfinite(recorded_at)),
    receipt jsonb NOT NULL CHECK(jsonb_typeof(receipt)='object' AND octet_length(receipt::text)<32768),
    PRIMARY KEY(facility_id,request_key_hash),
    CONSTRAINT laboratory_catalog_configuration_exact_subject CHECK(num_nonnulls(panel_id,test_id)=1)
);

CREATE FUNCTION laboratory_catalog_configuration_namespace() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE key uuid;
BEGIN
    key := (NEW.receipt->>'client_request_id')::uuid;
    IF key IS NULL OR key='00000000-0000-0000-0000-000000000000'
        OR NEW.request_key_hash IS DISTINCT FROM sha256(uuid_send(key)) THEN
        RAISE EXCEPTION 'laboratory_catalog_configuration_invalid';
    END IF;
    PERFORM laboratory_catalog_request_gate(NEW.facility_id,key);
    IF (TG_TABLE_NAME<>'laboratory_catalog_configuration_commands' AND EXISTS (
        SELECT 1 FROM laboratory_catalog_configuration_commands
        WHERE facility_id=NEW.facility_id AND request_key_hash=NEW.request_key_hash))
       OR (TG_TABLE_NAME='laboratory_catalog_configuration_commands' AND (
        EXISTS(SELECT 1 FROM laboratory_catalog_commands WHERE facility_id=NEW.facility_id AND request_key_hash=NEW.request_key_hash)
        OR EXISTS(SELECT 1 FROM laboratory_test_definition_commands WHERE facility_id=NEW.facility_id AND request_key_hash=NEW.request_key_hash)
        OR EXISTS(SELECT 1 FROM laboratory_panel_membership_commands WHERE facility_id=NEW.facility_id AND request_key_hash=NEW.request_key_hash))) THEN
        RAISE EXCEPTION 'laboratory_test_definition_request_conflict';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER laboratory_catalog_configuration_namespace BEFORE INSERT ON laboratory_catalog_configuration_commands
    FOR EACH ROW EXECUTE FUNCTION laboratory_catalog_configuration_namespace();
CREATE TRIGGER laboratory_catalog_configuration_namespace BEFORE INSERT ON laboratory_catalog_commands
    FOR EACH ROW EXECUTE FUNCTION laboratory_catalog_configuration_namespace();
CREATE TRIGGER laboratory_catalog_configuration_namespace BEFORE INSERT ON laboratory_test_definition_commands
    FOR EACH ROW EXECUTE FUNCTION laboratory_catalog_configuration_namespace();
CREATE TRIGGER laboratory_catalog_configuration_namespace BEFORE INSERT ON laboratory_panel_membership_commands
    FOR EACH ROW EXECUTE FUNCTION laboratory_catalog_configuration_namespace();

CREATE FUNCTION laboratory_catalog_configuration_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r jsonb; b jsonb; a jsonb; source jsonb; action text; input jsonb; target uuid; kind text;
BEGIN
    IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'laboratory_catalog_configuration_immutable'; END IF;
    target := COALESCE(NEW.panel_id,NEW.test_id);
    kind := CASE WHEN NEW.panel_id IS NOT NULL THEN 'panel' ELSE 'test_turnaround' END;
    source := laboratory_catalog_configuration_state(NEW.facility_id,target,kind)->'definition';
    r := NEW.receipt->'revision';
    a := r->'after'->'definition';
    b := r->'before'->'definition';
    action := NEW.receipt->'reviewed_input'->>'action';
    input := NEW.receipt->'reviewed_input'->'input';
    IF NOT COALESCE(
        laboratory_definition_keys(NEW.receipt,ARRAY['client_request_id','input_digest','reviewed_input','revision'])
        AND NEW.receipt->>'client_request_id'=input->>'client_request_id'
        AND NEW.receipt->>'input_digest'=encode(NEW.payload_digest,'hex')
        AND r->>'id'=NEW.id::text AND r->>'recorded_by_user_id'=NEW.actor_user_id::text
        AND r->>'subject_id'=target::text AND (r->>'recorded_at')::timestamptz=NEW.recorded_at
        AND (r->>'changed')::boolean=(b IS DISTINCT FROM a)
        AND r->'after'->>'kind'=kind AND source IS NOT NULL
        AND a-ARRAY['updated_at','catalog_changed_at']=source-ARRAY['updated_at','catalog_changed_at']
        AND (a->>'updated_at')::timestamptz IS NOT DISTINCT FROM (source->>'updated_at')::timestamptz
        AND (a->>'catalog_changed_at')::timestamptz IS NOT DISTINCT FROM (source->>'catalog_changed_at')::timestamptz
        AND EXISTS(SELECT 1 FROM users WHERE id=NEW.actor_user_id AND facility_id=NEW.facility_id)
        AND CASE action
          WHEN 'create_panel' THEN kind='panel' AND r->'before'='null'::jsonb AND a->>'version'='1'
            AND a->>'membership_generation'='0' AND a->'is_system_default'='false'::jsonb
            AND a->'is_facility_modified'='false'::jsonb
            AND a->>'code'=input->>'code' AND a->>'name'=input->>'name' AND a->'is_active'=input->'is_active'
          WHEN 'correct_panel_name' THEN kind='panel' AND r->'before'->>'kind'=kind
            AND NEW.receipt->'reviewed_input'->>'subject_id'=target::text
            AND b->>'version'=input->>'expected_version' AND a->>'name'=input->>'name'
            AND b-ARRAY['name','version','updated_at','catalog_changed_at','is_facility_modified']
                =a-ARRAY['name','version','updated_at','catalog_changed_at','is_facility_modified']
            AND (a->>'version')::bigint-(b->>'version')::bigint=
                CASE WHEN b->>'name' IS DISTINCT FROM a->>'name' THEN 1 ELSE 0 END
          WHEN 'correct_test_turnaround' THEN kind='test_turnaround' AND r->'before'->>'kind'=kind
            AND NEW.receipt->'reviewed_input'->>'subject_id'=target::text
            AND b->>'version'=input->>'expected_version' AND a->'turnaround_hours'=input->'turnaround_hours'
            AND b-ARRAY['turnaround_hours','version','catalog_changed_at','is_facility_modified']
                =a-ARRAY['turnaround_hours','version','catalog_changed_at','is_facility_modified']
            AND (a->>'version')::bigint-(b->>'version')::bigint=
                CASE WHEN b->'turnaround_hours' IS DISTINCT FROM a->'turnaround_hours' THEN 1 ELSE 0 END
          ELSE false END,
        false) THEN
        RAISE EXCEPTION 'laboratory_catalog_configuration_invalid';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER laboratory_catalog_configuration_evidence
    BEFORE INSERT OR UPDATE OR DELETE ON laboratory_catalog_configuration_commands
    FOR EACH ROW EXECUTE FUNCTION laboratory_catalog_configuration_evidence();
CREATE TRIGGER laboratory_catalog_configuration_truncate
    BEFORE TRUNCATE ON laboratory_catalog_configuration_commands
    FOR EACH STATEMENT EXECUTE FUNCTION laboratory_catalog_configuration_evidence();

CREATE FUNCTION laboratory_catalog_configuration_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (SELECT count(*) FROM audit_events WHERE facility_id=NEW.facility_id
        AND actor_user_id=NEW.actor_user_id AND event_type='laboratory.catalog.configuration'
        AND resource_type='laboratory_catalog' AND resource_id=COALESCE(NEW.panel_id,NEW.test_id)
        AND metadata=jsonb_build_object('command_id',NEW.id,'changed',NEW.receipt->'revision'->'changed'))<>1 THEN
        RAISE EXCEPTION 'laboratory_catalog_configuration_invalid';
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER laboratory_catalog_configuration_audit
    AFTER INSERT ON laboratory_catalog_configuration_commands
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION laboratory_catalog_configuration_audit();
