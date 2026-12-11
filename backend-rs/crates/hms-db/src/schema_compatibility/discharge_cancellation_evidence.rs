use anyhow::Context;
use sqlx::{Postgres, Transaction};

const MIGRATION: &str =
    include_str!("../../../../migrations/202612100075_discharge_cancellation_evidence.sql");
const GUARDS: [&str; 2] = [
    "discharge_cancellation_event_scope",
    "discharge_cancellation_event_immutable",
];

pub(super) async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    let bodies = GUARDS
        .iter()
        .map(|name| {
            MIGRATION
                .split_once(&format!("CREATE FUNCTION {name}()"))
                .and_then(|(_, definition)| definition.split("$$").nth(1))
                .context("Missing discharge cancellation guard definition")
        })
        .collect::<anyhow::Result<Vec<_>>>()?;
    Ok(sqlx::query_as(LAYOUT)
        .bind(&GUARDS[..])
        .bind(&bodies)
        .fetch_one(&mut **tx)
        .await?)
}

const LAYOUT: &str = r#"
WITH target AS (
    SELECT to_regclass('public.discharge_cancellation_events') AS events
),
columns(name, kind, required) AS (VALUES
    ('id','uuid'::regtype,true), ('facility_id','uuid'::regtype,true),
    ('discharge_case_id','uuid'::regtype,true), ('admission_case_id','uuid'::regtype,true),
    ('patient_id','uuid'::regtype,true), ('cancelled_by_user_id','uuid'::regtype,true),
    ('cancelled_at','timestamptz'::regtype,true), ('reason','text'::regtype,false),
    ('revision','int8'::regtype,true)
),
keys(kind, fields, referenced) AS (VALUES
    ('p',ARRAY['id'],NULL::regclass),
    ('u',ARRAY['discharge_case_id','revision'],NULL),
    ('u',ARRAY['discharge_case_id','cancelled_at'],NULL),
    ('f',ARRAY['facility_id'],to_regclass('public.facilities')),
    ('f',ARRAY['discharge_case_id'],to_regclass('public.discharge_cases')),
    ('f',ARRAY['admission_case_id'],to_regclass('public.admission_cases')),
    ('f',ARRAY['patient_id'],to_regclass('public.patients')),
    ('f',ARRAY['cancelled_by_user_id'],to_regclass('public.users'))
),
checks(expression) AS (VALUES ('(char_length(reason) <= 240)'), ('(revision > 0)')),
triggers(name, bits) AS (VALUES
    ('discharge_cancellation_event_scope', 7),
    ('discharge_cancellation_event_immutable', 58)
),
guard_functions AS (
    SELECT p.*, l.lanname FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.pronamespace='public'::regnamespace AND p.proname::text=ANY($1::text[])
),
expected_guards(name, body) AS (SELECT * FROM unnest($1::text[], $2::text[])),
constraints AS (
    SELECT c.*, ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num,ord)
      JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num ORDER BY k.ord) AS fields
    FROM pg_constraint c, target
    WHERE c.conrelid=events AND c.convalidated AND c.conislocal
      AND NOT c.condeferrable AND NOT c.condeferred AND c.conparentid=0
)
SELECT events IS NOT NULL OR EXISTS (SELECT 1 FROM guard_functions)
    OR EXISTS (SELECT 1 FROM triggers e JOIN pg_trigger g ON g.tgname=e.name
        JOIN pg_class c ON c.oid=g.tgrelid WHERE c.relnamespace='public'::regnamespace),
    EXISTS (SELECT 1 FROM pg_class c WHERE c.oid=events AND c.relkind='r' AND c.relpersistence='p'
        AND NOT c.relispartition AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity
        AND NOT EXISTS (SELECT 1 FROM pg_inherits h WHERE h.inhrelid=c.oid OR h.inhparent=c.oid))
    AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid=events AND a.attnum>0
         AND NOT a.attisdropped)=(SELECT count(*) FROM columns)
    AND NOT EXISTS (SELECT 1 FROM columns e WHERE NOT EXISTS (
        SELECT 1 FROM pg_attribute a WHERE a.attrelid=events AND a.attname=e.name
          AND a.atttypid=e.kind AND a.atttypmod=-1 AND a.attnotnull=e.required
          AND NOT a.attisdropped AND NOT a.atthasdef AND a.attgenerated='' AND a.attidentity=''
    ))
    AND NOT EXISTS (SELECT 1 FROM checks e WHERE NOT EXISTS (
        SELECT 1 FROM constraints c WHERE c.contype='c' AND NOT c.connoinherit
          AND pg_get_expr(c.conbin,c.conrelid)=e.expression
    ))
    AND NOT EXISTS (SELECT 1 FROM keys e WHERE NOT EXISTS (
        SELECT 1 FROM constraints c WHERE c.contype::text=e.kind AND c.fields=e.fields
          AND ((e.kind='f' AND c.confrelid=e.referenced
                AND c.confdeltype='r' AND c.confupdtype='a' AND c.confmatchtype='s'
                AND ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(num,ord)
                    JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.num ORDER BY k.ord)
                    =ARRAY['id']
                AND (SELECT count(*) FROM pg_trigger g WHERE g.tgconstraint=c.oid
                     AND g.tgisinternal AND g.tgenabled IN ('O','A'))=4)
               OR (e.kind<>'f' AND EXISTS (
                   SELECT 1 FROM pg_index i WHERE i.indexrelid=c.conindid AND i.indisunique
                     AND i.indisprimary=(e.kind='p') AND i.indimmediate AND i.indisvalid
                     AND i.indisready AND i.indislive AND i.indpred IS NULL AND i.indexprs IS NULL
               )))
    ))
    AND (SELECT count(*) FROM guard_functions)=2
    AND NOT EXISTS (SELECT 1 FROM expected_guards e WHERE NOT EXISTS (
        SELECT 1 FROM guard_functions p WHERE p.oid=to_regprocedure('public.'||e.name||'()')
          AND p.prorettype='trigger'::regtype AND p.lanname='plpgsql' AND p.prokind='f'
          AND p.provolatile='v' AND p.proparallel='u' AND NOT p.prosecdef AND NOT p.proisstrict
          AND NOT p.proretset AND p.proconfig IS NULL AND p.prosrc=e.body
    ))
    AND NOT EXISTS (SELECT 1 FROM triggers e WHERE NOT EXISTS (
        SELECT 1 FROM pg_trigger g WHERE g.tgrelid=events AND g.tgname=e.name
          AND g.tgfoid=to_regprocedure('public.'||e.name||'()')
          AND g.tgtype=e.bits AND g.tgenabled IN ('O','A') AND NOT g.tgisinternal
          AND NOT g.tgdeferrable AND NOT g.tginitdeferred AND g.tgconstraint=0 AND g.tgparentid=0
          AND g.tgnargs=0 AND g.tgqual IS NULL AND g.tgoldtable IS NULL AND g.tgnewtable IS NULL
          AND cardinality(g.tgattr::smallint[])=0
    ))
FROM target
"#;
