-- Independently authored facility catalogue display values. Historical orders,
-- billing service prices, invoices and the clinical result model stay unchanged.
CREATE FUNCTION laboratory_catalog_values_valid(value jsonb, kind text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE price jsonb; ranges jsonb; rng jsonb; keys text[] := ARRAY[]::text[];
    lab text; unit_value text; cite text; low text; high text;
    ws constant text := U&'\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000';
BEGIN
    IF kind IS NULL OR kind NOT IN ('test','panel') OR NOT laboratory_definition_keys(value,ARRAY['list_price','reference_ranges']) THEN
        RETURN false;
    END IF;
    price := value->'list_price';
    ranges := value->'reference_ranges';
    IF price <> 'null'::jsonb THEN
        IF NOT COALESCE(laboratory_definition_keys(price,ARRAY['currency','amount_minor'])
            AND price->>'currency'='GHS' AND jsonb_typeof(price->'amount_minor')='number'
            AND (price->>'amount_minor') ~ '^(0|[1-9][0-9]{0,9})$',false) THEN
            RETURN false;
        END IF;
    END IF;
    IF jsonb_typeof(ranges) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
    IF jsonb_array_length(ranges)>32 OR (kind='panel' AND jsonb_array_length(ranges)>0) THEN
        RETURN false;
    END IF;
    FOR rng IN SELECT item FROM jsonb_array_elements(ranges) AS rows(item) LOOP
        IF NOT laboratory_definition_keys(rng,ARRAY['label','lower','upper','unit','source_citation'])
            OR NOT laboratory_definition_text(rng->'label',120,480,false)
            OR NOT laboratory_definition_text(rng->'unit',30,120,false)
            OR NOT laboratory_definition_text(rng->'source_citation',500,2000,false) THEN
            RETURN false;
        END IF;
        lab := rng->>'label'; unit_value := rng->>'unit'; cite := rng->>'source_citation';
        IF btrim(lab,ws) IS DISTINCT FROM lab OR btrim(unit_value,ws) IS DISTINCT FROM unit_value
            OR btrim(cite,ws) IS DISTINCT FROM cite OR lab=ANY(keys) THEN RETURN false; END IF;
        keys := array_append(keys,lab);
        low := rng->>'lower'; high := rng->>'upper';
        IF (low IS NULL AND high IS NULL)
            OR (low IS NOT NULL AND (jsonb_typeof(rng->'lower')<>'string' OR low !~ '^-?(0|[1-9][0-9]{0,5})([.][0-9]{1,4})?$'))
            OR (high IS NOT NULL AND (jsonb_typeof(rng->'upper')<>'string' OR high !~ '^-?(0|[1-9][0-9]{0,5})([.][0-9]{1,4})?$')) THEN
            RETURN false;
        END IF;
        IF low::numeric > high::numeric THEN RETURN false; END IF;
    END LOOP;
    RETURN true;
END $$;
ALTER TABLE lab_tests ADD COLUMN authored_catalog_values jsonb
    CONSTRAINT laboratory_test_authored_values CHECK (authored_catalog_values IS NULL OR laboratory_catalog_values_valid(authored_catalog_values,'test'));
ALTER TABLE lab_panels ADD COLUMN authored_catalog_values jsonb
    CONSTRAINT laboratory_panel_authored_values CHECK (authored_catalog_values IS NULL OR laboratory_catalog_values_valid(authored_catalog_values,'panel'));

CREATE FUNCTION laboratory_catalog_values_state(facility uuid,target uuid,kind text)
RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT CASE kind WHEN 'test' THEN (
   SELECT jsonb_build_object('kind','test','subject_id',id,'version',version::text,
     'values',COALESCE(authored_catalog_values,'{"list_price":null,"reference_ranges":[]}'::jsonb))
   FROM lab_tests WHERE id=target AND facility_id=facility)
 WHEN 'panel' THEN (
   SELECT jsonb_build_object('kind','panel','subject_id',id,'version',version::text,
     'values',COALESCE(authored_catalog_values,'{"list_price":null,"reference_ranges":[]}'::jsonb))
   FROM lab_panels WHERE id=target AND facility_id=facility)
 END
$$;

CREATE TABLE laboratory_catalog_value_commands (
    id uuid NOT NULL UNIQUE,
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    test_id uuid REFERENCES lab_tests(id) ON DELETE RESTRICT,
    panel_id uuid REFERENCES lab_panels(id) ON DELETE RESTRICT,
    request_key_hash bytea NOT NULL CHECK(octet_length(request_key_hash)=32),
    payload_digest bytea NOT NULL CHECK(octet_length(payload_digest)=32),
    receipt jsonb NOT NULL CHECK(jsonb_typeof(receipt)='object' AND octet_length(receipt::text) <= 524288),
    recorded_at timestamptz NOT NULL CHECK(isfinite(recorded_at)),
    PRIMARY KEY(facility_id,request_key_hash),
    CONSTRAINT laboratory_catalog_value_exact_subject CHECK(num_nonnulls(test_id,panel_id)=1)
);
CREATE FUNCTION laboratory_catalog_values_namespace() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE key uuid;
BEGIN
    key := (NEW.receipt->>'client_request_id')::uuid;
    IF key IS NULL OR key='00000000-0000-0000-0000-000000000000'
      OR NEW.request_key_hash IS DISTINCT FROM sha256(uuid_send(key)) THEN
        RAISE EXCEPTION 'laboratory_catalog_values_invalid';
    END IF;
    PERFORM laboratory_catalog_request_gate(NEW.facility_id,key);
    IF (TG_TABLE_NAME<>'laboratory_catalog_value_commands' AND EXISTS (
        SELECT 1 FROM laboratory_catalog_value_commands WHERE facility_id=NEW.facility_id AND request_key_hash=NEW.request_key_hash))
       OR (TG_TABLE_NAME='laboratory_catalog_value_commands' AND (
        EXISTS(SELECT 1 FROM laboratory_catalog_commands WHERE facility_id=NEW.facility_id AND request_key_hash=NEW.request_key_hash)
        OR EXISTS(SELECT 1 FROM laboratory_test_definition_commands WHERE facility_id=NEW.facility_id AND request_key_hash=NEW.request_key_hash)
        OR EXISTS(SELECT 1 FROM laboratory_panel_membership_commands WHERE facility_id=NEW.facility_id AND request_key_hash=NEW.request_key_hash)
        OR EXISTS(SELECT 1 FROM laboratory_catalog_configuration_commands WHERE facility_id=NEW.facility_id AND request_key_hash=NEW.request_key_hash))) THEN
        RAISE EXCEPTION 'laboratory_test_definition_request_conflict';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER laboratory_catalog_values_namespace BEFORE INSERT ON laboratory_catalog_value_commands
    FOR EACH ROW EXECUTE FUNCTION laboratory_catalog_values_namespace();
CREATE TRIGGER laboratory_catalog_values_namespace BEFORE INSERT ON laboratory_catalog_commands
    FOR EACH ROW EXECUTE FUNCTION laboratory_catalog_values_namespace();
CREATE TRIGGER laboratory_catalog_values_namespace BEFORE INSERT ON laboratory_test_definition_commands
    FOR EACH ROW EXECUTE FUNCTION laboratory_catalog_values_namespace();
CREATE TRIGGER laboratory_catalog_values_namespace BEFORE INSERT ON laboratory_panel_membership_commands
    FOR EACH ROW EXECUTE FUNCTION laboratory_catalog_values_namespace();
CREATE TRIGGER laboratory_catalog_values_namespace BEFORE INSERT ON laboratory_catalog_configuration_commands
    FOR EACH ROW EXECUTE FUNCTION laboratory_catalog_values_namespace();

CREATE FUNCTION laboratory_catalog_values_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b jsonb; a jsonb; input jsonb; kind text; target uuid;
BEGIN
    IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'laboratory_catalog_values_immutable'; END IF;
    b:=NEW.receipt->'before'; a:=NEW.receipt->'after'; input:=NEW.receipt->'reviewed_input';
    target := COALESCE(NEW.test_id,NEW.panel_id);
    kind := CASE WHEN NEW.test_id IS NOT NULL THEN 'test' ELSE 'panel' END;
    IF NOT COALESCE(
        laboratory_definition_keys(NEW.receipt,ARRAY['id','client_request_id','input_digest','reviewed_input','before','after','changed','recorded_at','recorded_by_user_id'])
        AND laboratory_definition_keys(input,ARRAY['client_request_id','expected_version','values','reason'])
        AND laboratory_definition_keys(b,ARRAY['kind','subject_id','version','values'])
        AND laboratory_definition_keys(a,ARRAY['kind','subject_id','version','values'])
        AND NEW.receipt->>'id'=NEW.id::text AND NEW.receipt->>'recorded_by_user_id'=NEW.actor_user_id::text
        AND (NEW.receipt->>'recorded_at')::timestamptz=NEW.recorded_at
        AND NEW.receipt->>'client_request_id'=input->>'client_request_id'
        AND NEW.receipt->>'input_digest'=encode(NEW.payload_digest,'hex')
        AND laboratory_definition_text(input->'reason',1000,4000,false)
        AND b->>'kind'=kind AND b->>'subject_id'=target::text AND b->>'version'=input->>'expected_version'
        AND laboratory_definition_version(b->'version') AND laboratory_definition_version(a->'version')
        AND laboratory_catalog_values_valid(b->'values',kind) AND a->'values'=input->'values'
        AND a=laboratory_catalog_values_state(NEW.facility_id,target,kind)
        AND NEW.receipt->'changed'=to_jsonb(b->'values' IS DISTINCT FROM a->'values')
        AND (a->>'version')::bigint-(b->>'version')::bigint=
           CASE WHEN b->'values' IS DISTINCT FROM a->'values' THEN 1 ELSE 0 END
        AND EXISTS(SELECT 1 FROM users WHERE id=NEW.actor_user_id AND facility_id=NEW.facility_id),false
    ) THEN RAISE EXCEPTION 'laboratory_catalog_values_invalid'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER laboratory_catalog_values_evidence BEFORE INSERT OR UPDATE OR DELETE ON laboratory_catalog_value_commands
    FOR EACH ROW EXECUTE FUNCTION laboratory_catalog_values_evidence();
CREATE TRIGGER laboratory_catalog_values_truncate BEFORE TRUNCATE ON laboratory_catalog_value_commands
    FOR EACH STATEMENT EXECUTE FUNCTION laboratory_catalog_values_evidence();
CREATE FUNCTION laboratory_catalog_values_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (SELECT count(*) FROM audit_events WHERE facility_id=NEW.facility_id
          AND actor_user_id=NEW.actor_user_id AND resource_id=COALESCE(NEW.test_id,NEW.panel_id)
          AND event_type='laboratory.catalog.values' AND resource_type='laboratory_catalog'
          AND metadata->>'command_id'=NEW.id::text
          AND metadata=jsonb_build_object('command_id',NEW.id,'changed',NEW.receipt->'changed'))<>1 THEN
        RAISE EXCEPTION 'laboratory_catalog_values_invalid';
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER laboratory_catalog_values_audit
    AFTER INSERT ON laboratory_catalog_value_commands DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION laboratory_catalog_values_audit();
