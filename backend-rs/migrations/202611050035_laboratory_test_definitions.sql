-- Additive governed scalar commands. Never rewrite 033/034 or historical observations.
CREATE FUNCTION laboratory_test_code_key(value text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
 SELECT translate(btrim(value,' '),'abcdefghijklmnopqrstuvwxyz','ABCDEFGHIJKLMNOPQRSTUVWXYZ')
$$;
CREATE INDEX laboratory_test_code_claim_idx ON lab_tests(facility_id,(laboratory_test_code_key(code) COLLATE "C"));
CREATE FUNCTION laboratory_test_code_claim_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE key text;
BEGIN
 key:=laboratory_test_code_key(NEW.code);
 PERFORM laboratory_catalog_code_gate('test',NEW.facility_id,key);
 IF EXISTS(SELECT 1 FROM lab_tests WHERE facility_id=NEW.facility_id AND id<>NEW.id
   AND laboratory_test_code_key(code) COLLATE "C"=key COLLATE "C")
 THEN RAISE EXCEPTION 'laboratory_test_code_conflict';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER laboratory_test_code_claim BEFORE INSERT ON lab_tests
 FOR EACH ROW EXECUTE FUNCTION laboratory_test_code_claim_guard();

CREATE FUNCTION laboratory_definition_keys(value jsonb,keys text[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE WHEN jsonb_typeof(value)='object' THEN
  value ?& keys AND NOT EXISTS(SELECT 1 FROM jsonb_object_keys(value) k WHERE NOT(k=ANY(keys))) ELSE false END
$$;
CREATE FUNCTION laboratory_definition_version(value jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
 RETURN COALESCE(jsonb_typeof(value)='string' AND value#>>'{}' ~ '^[1-9][0-9]{0,18}$'
  AND (value#>>'{}')::bigint>0,false);
EXCEPTION WHEN numeric_value_out_of_range OR invalid_text_representation THEN RETURN false;
END $$;
CREATE FUNCTION laboratory_definition_text(value jsonb,chars integer,bytes integer,nullable boolean) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
 SELECT COALESCE((nullable AND value='null'::jsonb) OR (jsonb_typeof(value)='string'
  AND length(value#>>'{}') BETWEEN 1 AND chars AND octet_length(value#>>'{}')<=bytes
  AND value#>>'{}' !~ '[[:cntrl:]]'),false)
$$;
CREATE FUNCTION laboratory_test_definition_state(facility uuid,target uuid) RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_build_object('id',id,'code',code,'name',name,'category',category,
 'specimen_type',specimen_type,'result_unit',result_unit,'is_active',is_active,
 'is_system_default',is_system_default,'is_facility_modified',is_facility_modified,
 'created_at',created_at,'updated_at',updated_at,'version',version::text,'catalog_changed_at',catalog_changed_at)
 FROM lab_tests WHERE facility_id=facility AND id=target
$$;
CREATE FUNCTION laboratory_test_definition_valid(value jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
 RETURN COALESCE(laboratory_definition_keys(value,ARRAY['id','code','name','category','specimen_type','result_unit',
  'is_active','is_system_default','is_facility_modified','created_at','updated_at','version','catalog_changed_at'])
  AND (value->>'id')::uuid<>'00000000-0000-0000-0000-000000000000'::uuid
  AND jsonb_typeof(value->'code')='string' AND jsonb_typeof(value->'name')='string'
  AND jsonb_typeof(value->'specimen_type')='string'
  AND jsonb_typeof(value->'category') IN('string','null') AND jsonb_typeof(value->'result_unit') IN('string','null')
  AND jsonb_typeof(value->'is_active')='boolean' AND jsonb_typeof(value->'is_system_default')='boolean'
  AND jsonb_typeof(value->'is_facility_modified')='boolean' AND laboratory_definition_version(value->'version')
  AND jsonb_typeof(value->'created_at')='string' AND isfinite((value->>'created_at')::timestamptz)
  AND jsonb_typeof(value->'updated_at')='string' AND isfinite((value->>'updated_at')::timestamptz)
  AND (value->'catalog_changed_at'='null'::jsonb OR
   (jsonb_typeof(value->'catalog_changed_at')='string' AND isfinite((value->>'catalog_changed_at')::timestamptz))),false);
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;
CREATE FUNCTION laboratory_test_definition_input_valid(value jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE input jsonb;changes jsonb;
BEGIN
 input:=value->'input';
 IF value->>'action'='create' THEN
  RETURN COALESCE(laboratory_definition_keys(value,ARRAY['action','input'])
   AND laboratory_definition_keys(input,ARRAY['client_request_id','code','name','category','specimen_type','result_unit','is_active','reason'])
   AND (input->>'client_request_id')::uuid<>'00000000-0000-0000-0000-000000000000'::uuid
   AND jsonb_typeof(input->'code')='string' AND octet_length(input->>'code') BETWEEN 1 AND 20
   AND input->>'code' ~ '^[!-~]+$' AND input->>'code'=laboratory_test_code_key(input->>'code') COLLATE "C"
   AND laboratory_definition_text(input->'name',255,1020,false)
   AND laboratory_definition_text(input->'category',30,120,true)
   AND laboratory_definition_text(input->'specimen_type',50,200,false)
   AND laboratory_definition_text(input->'result_unit',30,120,true)
   AND jsonb_typeof(input->'is_active')='boolean' AND laboratory_definition_text(input->'reason',1000,4000,false),false);
 ELSIF value->>'action'='correct' THEN
  changes:=input->'changes';
  RETURN COALESCE(laboratory_definition_keys(value,ARRAY['action','subject_id','input'])
   AND (value->>'subject_id')::uuid<>'00000000-0000-0000-0000-000000000000'::uuid
   AND laboratory_definition_keys(input,ARRAY['client_request_id','expected_version','changes','reason'])
   AND (input->>'client_request_id')::uuid<>'00000000-0000-0000-0000-000000000000'::uuid
   AND laboratory_definition_version(input->'expected_version') AND laboratory_definition_text(input->'reason',1000,4000,false)
   AND jsonb_typeof(changes)='object' AND changes<>'{}'::jsonb
   AND NOT EXISTS(SELECT 1 FROM jsonb_object_keys(changes) k WHERE k NOT IN('name','category','specimen_type','result_unit'))
   AND (NOT(changes?'name') OR laboratory_definition_text(changes->'name',255,1020,false))
   AND (NOT(changes?'category') OR laboratory_definition_text(changes->'category',30,120,true))
   AND (NOT(changes?'specimen_type') OR laboratory_definition_text(changes->'specimen_type',50,200,false))
   AND (NOT(changes?'result_unit') OR laboratory_definition_text(changes->'result_unit',30,120,true)),false);
 END IF;
 RETURN false;
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;

CREATE TABLE laboratory_test_definition_commands(
 id uuid PRIMARY KEY,
 facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
 subject_id uuid NOT NULL REFERENCES lab_tests(id) ON DELETE RESTRICT,
 actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 request_key_hash bytea NOT NULL CHECK(octet_length(request_key_hash)=32),
 payload_digest bytea NOT NULL CHECK(octet_length(payload_digest)=32),
 revision_id uuid NOT NULL UNIQUE,
 receipt jsonb NOT NULL CHECK(jsonb_typeof(receipt)='object'),
 recorded_at timestamptz NOT NULL CHECK(isfinite(recorded_at)),
 CONSTRAINT laboratory_definition_request_key UNIQUE(facility_id,request_key_hash)
);
CREATE TABLE laboratory_test_definition_revisions(
 id uuid PRIMARY KEY,
 command_id uuid NOT NULL UNIQUE REFERENCES laboratory_test_definition_commands(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
 facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
 subject_id uuid NOT NULL REFERENCES lab_tests(id) ON DELETE RESTRICT,
 actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 action text NOT NULL CHECK(action IN('create','correct')),
 before_version bigint CHECK(before_version>0),
 after_version bigint NOT NULL CHECK(after_version>0),
 changed boolean NOT NULL,
 revision jsonb NOT NULL CHECK(jsonb_typeof(revision)='object'),
 recorded_at timestamptz NOT NULL CHECK(isfinite(recorded_at))
);
ALTER TABLE laboratory_test_definition_commands ADD CONSTRAINT laboratory_definition_revision_fk
 FOREIGN KEY(revision_id) REFERENCES laboratory_test_definition_revisions(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX laboratory_test_definition_history_idx ON laboratory_test_definition_revisions(facility_id,subject_id,recorded_at DESC,id DESC);

CREATE FUNCTION laboratory_test_definition_namespace_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE key uuid;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'laboratory_test_definition_immutable';END IF;
 key:=(NEW.receipt->>'client_request_id')::uuid;
 PERFORM laboratory_catalog_request_gate(NEW.facility_id,key);
 IF TG_TABLE_NAME='laboratory_catalog_commands' THEN
  IF EXISTS(SELECT 1 FROM laboratory_test_definition_commands WHERE facility_id=NEW.facility_id AND request_key_hash=NEW.request_key_hash)
  THEN RAISE EXCEPTION 'laboratory_test_definition_request_conflict';END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM laboratory_catalog_commands WHERE facility_id=NEW.facility_id AND request_key_hash=NEW.request_key_hash)
  THEN RAISE EXCEPTION 'laboratory_test_definition_request_conflict';END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER laboratory_availability_definition_namespace BEFORE INSERT ON laboratory_catalog_commands
 FOR EACH ROW EXECUTE FUNCTION laboratory_test_definition_namespace_guard();
CREATE TRIGGER laboratory_definition_availability_namespace BEFORE INSERT ON laboratory_test_definition_commands
 FOR EACH ROW EXECUTE FUNCTION laboratory_test_definition_namespace_guard();

CREATE FUNCTION laboratory_test_definition_revision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r jsonb;b jsonb;a jsonb;source jsonb;material boolean;field text;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'laboratory_test_definition_immutable';END IF;
 r:=NEW.revision;b:=r->'before';a:=r->'after';
 source:=laboratory_test_definition_state(NEW.facility_id,NEW.subject_id);
 IF NEW.id='00000000-0000-0000-0000-000000000000'::uuid OR NEW.command_id='00000000-0000-0000-0000-000000000000'::uuid
  OR NOT laboratory_definition_keys(r,ARRAY['id','command_id','subject_id','action','before','after','recorded_at','recorded_by_user_id','changed'])
  OR NEW.id IS DISTINCT FROM(r->>'id')::uuid OR NEW.command_id IS DISTINCT FROM(r->>'command_id')::uuid
  OR NEW.subject_id IS DISTINCT FROM(r->>'subject_id')::uuid OR NEW.actor_user_id IS DISTINCT FROM(r->>'recorded_by_user_id')::uuid
  OR NEW.action IS DISTINCT FROM r->>'action' OR NEW.changed IS DISTINCT FROM(r->>'changed')::boolean
  OR NEW.recorded_at IS DISTINCT FROM(r->>'recorded_at')::timestamptz OR NEW.recorded_at>clock_timestamp()
  OR NOT EXISTS(SELECT 1 FROM users WHERE facility_id=NEW.facility_id AND id=NEW.actor_user_id)
  OR NOT laboratory_test_definition_valid(a) OR NEW.subject_id IS DISTINCT FROM(a->>'id')::uuid
  OR NEW.after_version IS DISTINCT FROM(a->>'version')::bigint
  OR source IS NULL
  OR (a-ARRAY['created_at','updated_at','catalog_changed_at']) IS DISTINCT FROM (source-ARRAY['created_at','updated_at','catalog_changed_at'])
  OR (a->>'created_at')::timestamptz IS DISTINCT FROM (source->>'created_at')::timestamptz
  OR (a->>'updated_at')::timestamptz IS DISTINCT FROM (source->>'updated_at')::timestamptz
  OR (a->>'catalog_changed_at')::timestamptz IS DISTINCT FROM (source->>'catalog_changed_at')::timestamptz
 THEN RAISE EXCEPTION 'laboratory_test_definition_invalid';END IF;
 IF NEW.action='create' THEN
  IF b IS DISTINCT FROM 'null'::jsonb OR NEW.before_version IS NOT NULL OR NEW.after_version<>1 OR NOT NEW.changed
   OR a->'is_system_default'<>'false'::jsonb OR a->'is_facility_modified'<>'false'::jsonb
   OR (a->>'created_at')::timestamptz IS DISTINCT FROM NEW.recorded_at
   OR (a->>'updated_at')::timestamptz IS DISTINCT FROM NEW.recorded_at
   OR a->'catalog_changed_at' IS DISTINCT FROM 'null'::jsonb
  THEN RAISE EXCEPTION 'laboratory_test_definition_invalid';END IF;
 ELSE
  IF NOT laboratory_test_definition_valid(b) OR NEW.before_version IS DISTINCT FROM(b->>'version')::bigint
   OR NEW.before_version IS NULL
   OR (a-ARRAY['name','category','specimen_type','result_unit','version','updated_at','catalog_changed_at','is_facility_modified'])
      IS DISTINCT FROM(b-ARRAY['name','category','specimen_type','result_unit','version','updated_at','catalog_changed_at','is_facility_modified'])
  THEN RAISE EXCEPTION 'laboratory_test_definition_invalid';END IF;
  material:=false;
  FOREACH field IN ARRAY ARRAY['name','category','specimen_type','result_unit'] LOOP
   material:=material OR a->field IS DISTINCT FROM b->field;
  END LOOP;
  IF NEW.changed IS DISTINCT FROM material THEN RAISE EXCEPTION 'laboratory_test_definition_invalid';END IF;
  IF NOT material THEN
   IF a IS DISTINCT FROM b THEN RAISE EXCEPTION 'laboratory_test_definition_invalid';END IF;
  ELSE
   IF NEW.before_version=9223372036854775807 OR NEW.after_version<>NEW.before_version+1
    OR a->'updated_at' IS DISTINCT FROM a->'catalog_changed_at'
    OR (a->>'catalog_changed_at')::timestamptz IS DISTINCT FROM NEW.recorded_at
    OR (a->>'is_facility_modified')::boolean IS DISTINCT FROM
      ((b->>'is_facility_modified')::boolean OR (b->>'is_system_default')::boolean)
   THEN RAISE EXCEPTION 'laboratory_test_definition_invalid';END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER laboratory_definition_revision_immutable BEFORE INSERT OR UPDATE OR DELETE ON laboratory_test_definition_revisions
 FOR EACH ROW EXECUTE FUNCTION laboratory_test_definition_revision_guard();

CREATE FUNCTION laboratory_test_definition_command_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r jsonb;v jsonb;i jsonb;field text;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'laboratory_test_definition_immutable';END IF;
 r:=NEW.receipt;v:=r->'revision';i:=r->'reviewed_input';
 IF NEW.id='00000000-0000-0000-0000-000000000000'::uuid OR NEW.revision_id='00000000-0000-0000-0000-000000000000'::uuid
  OR NOT laboratory_definition_keys(r,ARRAY['command_id','client_request_id','input_digest','reviewed_input','revision'])
  OR NOT laboratory_test_definition_input_valid(i)
  OR NEW.id IS DISTINCT FROM(r->>'command_id')::uuid OR NEW.id IS DISTINCT FROM(v->>'command_id')::uuid
  OR NEW.revision_id IS DISTINCT FROM(v->>'id')::uuid OR NEW.subject_id IS DISTINCT FROM(v->>'subject_id')::uuid
  OR NEW.actor_user_id IS DISTINCT FROM(v->>'recorded_by_user_id')::uuid
  OR NEW.recorded_at IS DISTINCT FROM(v->>'recorded_at')::timestamptz
  OR NEW.request_key_hash IS DISTINCT FROM sha256(uuid_send((r->>'client_request_id')::uuid))
  OR r->'client_request_id' IS DISTINCT FROM i->'input'->'client_request_id'
  OR encode(NEW.payload_digest,'hex') IS DISTINCT FROM r->>'input_digest'
  OR i->'action' IS DISTINCT FROM v->'action'
 THEN RAISE EXCEPTION 'laboratory_test_definition_invalid';END IF;
 IF i->>'action'='create' THEN
  FOREACH field IN ARRAY ARRAY['code','name','category','specimen_type','result_unit','is_active'] LOOP
   IF i->'input'->field IS DISTINCT FROM v->'after'->field THEN RAISE EXCEPTION 'laboratory_test_definition_invalid';END IF;
  END LOOP;
 ELSE
  IF NEW.subject_id IS DISTINCT FROM(i->>'subject_id')::uuid
   OR i->'input'->'expected_version' IS DISTINCT FROM v->'before'->'version'
  THEN RAISE EXCEPTION 'laboratory_test_definition_invalid';END IF;
  FOREACH field IN ARRAY ARRAY['name','category','specimen_type','result_unit'] LOOP
   IF (v->'after'->field) IS DISTINCT FROM (
    CASE WHEN (i->'input'->'changes') ? field THEN i->'input'->'changes'->field ELSE v->'before'->field END
   )
   THEN RAISE EXCEPTION 'laboratory_test_definition_invalid';END IF;
  END LOOP;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER laboratory_definition_command_immutable BEFORE INSERT OR UPDATE OR DELETE ON laboratory_test_definition_commands
 FOR EACH ROW EXECUTE FUNCTION laboratory_test_definition_command_guard();
CREATE FUNCTION laboratory_test_definition_complete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM laboratory_test_definition_revisions r WHERE r.id=NEW.revision_id AND r.command_id=NEW.id
  AND r.facility_id=NEW.facility_id AND r.subject_id=NEW.subject_id AND r.actor_user_id=NEW.actor_user_id
  AND r.recorded_at=NEW.recorded_at AND r.revision=NEW.receipt->'revision')
  OR (SELECT count(*) FROM audit_events a WHERE a.facility_id=NEW.facility_id AND a.actor_user_id=NEW.actor_user_id
   AND a.resource_type='laboratory_catalog' AND a.resource_id=NEW.subject_id
   AND a.event_type='laboratory.catalog.'||(NEW.receipt->'reviewed_input'->>'action')||'_test_definition'
   AND a.metadata->>'command_id'=NEW.id::text AND a.metadata->>'revision_id'=NEW.revision_id::text
   AND a.metadata->>'version'=NEW.receipt->'revision'->'after'->>'version'
   AND a.metadata->'changed'=NEW.receipt->'revision'->'changed')<>1
 THEN RAISE EXCEPTION 'laboratory_test_definition_incomplete';END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER laboratory_definition_command_complete AFTER INSERT ON laboratory_test_definition_commands
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION laboratory_test_definition_complete_guard();
CREATE FUNCTION laboratory_test_definition_truncate_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'laboratory_test_definition_immutable';END $$;
CREATE TRIGGER laboratory_definition_command_truncate BEFORE TRUNCATE ON laboratory_test_definition_commands
 FOR EACH STATEMENT EXECUTE FUNCTION laboratory_test_definition_truncate_guard();
CREATE TRIGGER laboratory_definition_revision_truncate BEFORE TRUNCATE ON laboratory_test_definition_revisions
 FOR EACH STATEMENT EXECUTE FUNCTION laboratory_test_definition_truncate_guard();
