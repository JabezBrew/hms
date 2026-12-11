-- Reviewed complete recipe changes. Original evidence is separate from current
-- panel state and existing availability or scalar-definition originals.
CREATE TABLE laboratory_panel_membership_commands (
    id uuid NOT NULL UNIQUE,
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    panel_id uuid NOT NULL REFERENCES lab_panels(id) ON DELETE RESTRICT,
    actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    request_key_hash bytea NOT NULL CHECK(octet_length(request_key_hash)=32),
    payload_digest bytea NOT NULL CHECK(octet_length(payload_digest)=32),
    before_version bigint NOT NULL CHECK(before_version>0),
    after_version bigint NOT NULL CHECK(after_version>=before_version),
    added_count integer NOT NULL CHECK(added_count BETWEEN 0 AND 500),
    removed_count integer NOT NULL CHECK(removed_count BETWEEN 0 AND 500),
    recorded_at timestamptz NOT NULL CHECK(isfinite(recorded_at)),
    receipt jsonb NOT NULL CHECK(jsonb_typeof(receipt)='object' AND octet_length(receipt::text)<3145728),
    PRIMARY KEY(facility_id,request_key_hash),
    CONSTRAINT laboratory_panel_membership_version_effect CHECK (
        after_version - before_version BETWEEN added_count + removed_count
            AND added_count + removed_count + CASE WHEN added_count + removed_count > 0 THEN 1 ELSE 0 END
    )
);
CREATE INDEX laboratory_panel_membership_history_idx
    ON laboratory_panel_membership_commands(facility_id,panel_id,recorded_at DESC,id DESC);

-- A configured request UUID is permanently owned across catalog command families.
-- Existing 033/035 intrinsic guards remain unchanged.
CREATE FUNCTION laboratory_panel_membership_request_family() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE key uuid;
BEGIN
    key := (NEW.receipt->>'client_request_id')::uuid;
    IF key IS NULL OR key='00000000-0000-0000-0000-000000000000'
        OR NEW.request_key_hash IS DISTINCT FROM sha256(uuid_send(key)) THEN
        RAISE EXCEPTION 'laboratory_panel_membership_invalid';
    END IF;
    PERFORM laboratory_catalog_request_gate(NEW.facility_id,key);
    IF (TG_TABLE_NAME<>'laboratory_panel_membership_commands' AND EXISTS (
        SELECT 1 FROM laboratory_panel_membership_commands
        WHERE facility_id=NEW.facility_id AND request_key_hash=NEW.request_key_hash))
       OR (TG_TABLE_NAME='laboratory_panel_membership_commands' AND (
        EXISTS(SELECT 1 FROM laboratory_catalog_commands WHERE facility_id=NEW.facility_id AND request_key_hash=NEW.request_key_hash)
        OR EXISTS(SELECT 1 FROM laboratory_test_definition_commands WHERE facility_id=NEW.facility_id AND request_key_hash=NEW.request_key_hash))) THEN
        RAISE EXCEPTION 'laboratory_test_definition_request_conflict';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER laboratory_panel_membership_request_family
    BEFORE INSERT ON laboratory_panel_membership_commands
    FOR EACH ROW EXECUTE FUNCTION laboratory_panel_membership_request_family();
CREATE TRIGGER laboratory_panel_membership_request_family
    BEFORE INSERT ON laboratory_catalog_commands
    FOR EACH ROW EXECUTE FUNCTION laboratory_panel_membership_request_family();
CREATE TRIGGER laboratory_panel_membership_request_family
    BEFORE INSERT ON laboratory_test_definition_commands
    FOR EACH ROW EXECUTE FUNCTION laboratory_panel_membership_request_family();

CREATE FUNCTION laboratory_panel_membership_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE revision jsonb; reviewed jsonb; final_panel jsonb; actual uuid[];
    desired uuid[]; baseline uuid[]; reviewed_members uuid[]; expected_members uuid[];
BEGIN
    IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'laboratory_panel_membership_immutable'; END IF;
    revision := NEW.receipt->'revision';
    reviewed := revision->'reviewed';
    final_panel := revision->'resulting_panel';
    IF NOT COALESCE(
        NEW.receipt ?& ARRAY['client_request_id','input_digest','reviewed_input','revision']
        AND (SELECT count(*) FROM jsonb_object_keys(NEW.receipt))=4
        AND NEW.receipt->>'input_digest'=encode(NEW.payload_digest,'hex')
        AND NEW.receipt->'reviewed_input'->>'client_request_id'=NEW.receipt->>'client_request_id'
        AND NEW.receipt->'reviewed_input'->>'review_digest'=reviewed->>'review_digest'
        AND reviewed->>'review_digest' ~ '^[a-f0-9]{64}$'
        AND NEW.receipt->'reviewed_input'->'baseline_test_ids'=reviewed->'baseline_test_ids'
        AND NEW.receipt->'reviewed_input'->'desired_test_ids'=reviewed->'desired_test_ids'
        AND revision->>'id'=NEW.id::text AND revision->>'recorded_by_user_id'=NEW.actor_user_id::text
        AND (revision->>'recorded_at')::timestamptz=NEW.recorded_at
        AND (revision->>'changed')::boolean=(NEW.after_version<>NEW.before_version)
        AND reviewed->>'schema_version'='1' AND reviewed->'panel'->>'id'=NEW.panel_id::text
        AND reviewed->'panel'->>'version'=NEW.before_version::text
        AND final_panel->>'id'=NEW.panel_id::text AND final_panel->>'version'=NEW.after_version::text
        AND (final_panel->>'membership_generation')::bigint-(reviewed->'panel'->>'membership_generation')::bigint=NEW.added_count+NEW.removed_count
        AND NEW.receipt->'reviewed_input'->>'expected_panel_version'=NEW.before_version::text
        AND NEW.receipt->'reviewed_input'->>'expected_membership_generation'=reviewed->'panel'->>'membership_generation'
        AND jsonb_array_length(reviewed->'added_test_ids')=NEW.added_count
        AND jsonb_array_length(reviewed->'removed_test_ids')=NEW.removed_count
        AND jsonb_array_length(reviewed->'baseline_test_ids')<=500
        AND jsonb_array_length(reviewed->'desired_test_ids')<=500
        AND jsonb_array_length(reviewed->'members')<=1000
        AND EXISTS(SELECT 1 FROM users WHERE id=NEW.actor_user_id AND facility_id=NEW.facility_id)
        AND EXISTS(SELECT 1 FROM lab_panels p WHERE p.id=NEW.panel_id AND p.facility_id=NEW.facility_id
            AND p.version=NEW.after_version AND p.membership_generation::text=final_panel->>'membership_generation'
            AND p.name=final_panel->>'name' AND p.code=final_panel->>'code'
            AND p.is_active::text=final_panel->>'is_active'
            AND p.is_system_default::text=final_panel->>'is_system_default'
            AND p.is_facility_modified::text=final_panel->>'is_facility_modified'
            AND p.updated_at=(final_panel->>'updated_at')::timestamptz
            AND p.catalog_changed_at IS NOT DISTINCT FROM (final_panel->>'catalog_changed_at')::timestamptz),
        false) THEN
        RAISE EXCEPTION 'laboratory_panel_membership_invalid';
    END IF;

    SELECT COALESCE(array_agg(test_id ORDER BY test_id),ARRAY[]::uuid[]) INTO actual
        FROM lab_panel_tests WHERE panel_id=NEW.panel_id;
    SELECT COALESCE(array_agg(id::uuid ORDER BY ord),ARRAY[]::uuid[]) INTO desired
        FROM jsonb_array_elements_text(reviewed->'desired_test_ids') WITH ORDINALITY s(id,ord);
    IF desired IS DISTINCT FROM actual THEN RAISE EXCEPTION 'laboratory_panel_membership_invalid'; END IF;
    SELECT COALESCE(array_agg(id::uuid ORDER BY ord),ARRAY[]::uuid[]) INTO baseline
        FROM jsonb_array_elements_text(reviewed->'baseline_test_ids') WITH ORDINALITY s(id,ord);
    SELECT ARRAY(SELECT unnest(baseline) UNION SELECT unnest(desired) ORDER BY 1) INTO expected_members;
    SELECT COALESCE(array_agg((m->'facts'->>'id')::uuid ORDER BY ord),ARRAY[]::uuid[]) INTO reviewed_members
        FROM jsonb_array_elements(reviewed->'members') WITH ORDINALITY s(m,ord);
    IF reviewed_members IS DISTINCT FROM expected_members OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(reviewed->'members') WITH ORDINALITY s(m,ord)
        LEFT JOIN lab_tests t ON t.facility_id=NEW.facility_id AND t.id=(m->'facts'->>'id')::uuid
        WHERE t.id IS NULL OR m->'facts' IS DISTINCT FROM jsonb_build_object(
             'id',t.id,'code',t.code,'name',t.name,'category',t.category,'specimen_type',t.specimen_type,
             'result_unit',t.result_unit,'is_active',t.is_active,'version',t.version::text)
        OR NOT COALESCE(m->>'facts_digest' ~ '^[a-f0-9]{64}$',false)
        OR NEW.receipt->'reviewed_input'->'member_fences'->((ord-1)::integer) IS DISTINCT FROM
             jsonb_build_object('id',t.id,'version',t.version::text,'facts_digest',m->>'facts_digest')
    ) OR jsonb_array_length(NEW.receipt->'reviewed_input'->'member_fences') IS DISTINCT FROM cardinality(expected_members) THEN
        RAISE EXCEPTION 'laboratory_panel_membership_invalid';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER laboratory_panel_membership_evidence_guard
    BEFORE INSERT OR UPDATE OR DELETE ON laboratory_panel_membership_commands
    FOR EACH ROW EXECUTE FUNCTION laboratory_panel_membership_evidence_guard();
CREATE TRIGGER laboratory_panel_membership_truncate_guard
    BEFORE TRUNCATE ON laboratory_panel_membership_commands
    FOR EACH STATEMENT EXECUTE FUNCTION laboratory_panel_membership_evidence_guard();

CREATE FUNCTION laboratory_panel_membership_require_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (SELECT count(*) FROM audit_events
        WHERE facility_id=NEW.facility_id AND actor_user_id=NEW.actor_user_id
          AND event_type='laboratory.catalog.panel_membership' AND resource_type='laboratory_catalog'
          AND resource_id=NEW.panel_id AND metadata = jsonb_build_object('command_id',NEW.id,
              'changed',NEW.after_version<>NEW.before_version,'added_count',NEW.added_count,'removed_count',NEW.removed_count)) <> 1 THEN
        RAISE EXCEPTION 'laboratory_panel_membership_invalid';
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER laboratory_panel_membership_require_audit
    AFTER INSERT ON laboratory_panel_membership_commands DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION laboratory_panel_membership_require_audit();
