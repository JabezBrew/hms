//! Ensure the immutable rejection evidence and result entry fence are live.
use super::{
    committed_checksum, CASH_SESSION_MOVEMENTS_BREAKING_EPOCH,
    LABORATORY_SPECIMEN_REJECTIONS_BREAKING_EPOCH,
};
use sqlx::{Postgres, Transaction};

pub(super) async fn committed_epoch(
    tx: &mut Transaction<'_, Postgres>,
    history: bool,
    previous: i64,
) -> anyhow::Result<i64> {
    let (any, complete): (bool, bool) = sqlx::query_as(r#"
WITH triggers(relation,name,proc,kind,deferred) AS (VALUES
    ('laboratory_specimen_rejections','laboratory_specimen_rejection_evidence_guard','laboratory_specimen_rejection_evidence_guard()',31,false),
    ('laboratory_specimen_rejections','laboratory_specimen_rejection_truncate_guard','laboratory_specimen_rejection_evidence_guard()',34,false),
    ('laboratory_specimen_rejections','laboratory_specimen_rejection_audit_guard','laboratory_specimen_rejection_audit_guard()',5,true),
    ('lab_specimens','laboratory_specimen_rejection_terminal_guard','laboratory_specimen_rejection_evidence_guard()',19,false),
    ('lab_results','laboratory_result_specimen_rejection_guard','laboratory_result_specimen_rejection_guard()',23,false)),
layout AS (SELECT to_regclass('public.laboratory_specimen_rejections') AS evidence),
columns(name,kind) AS (VALUES ('specimen_id','uuid'::regtype),('facility_id','uuid'::regtype),('order_id','uuid'::regtype),
    ('patient_id','uuid'::regtype),('actor_user_id','uuid'::regtype),('reason','text'::regtype),('recorded_at','timestamptz'::regtype)),
foreign_keys(column_name,target) AS (VALUES ('specimen_id','lab_specimens'),('facility_id','facilities'),
    ('order_id','lab_orders'),('patient_id','patients'),('actor_user_id','users'))
SELECT evidence IS NOT NULL
    OR EXISTS(SELECT 1 FROM pg_trigger g WHERE g.tgname::text IN (SELECT name FROM triggers) AND NOT g.tgisinternal)
    OR EXISTS(SELECT 1 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
        AND p.proname::text IN (SELECT split_part(proc,'(',1) FROM triggers)),
    evidence IS NOT NULL
AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid=evidence AND a.attnum>0 AND NOT a.attisdropped)=7
AND NOT EXISTS(SELECT 1 FROM columns c WHERE NOT EXISTS(
    SELECT 1 FROM pg_attribute a WHERE a.attrelid=evidence AND a.attname=c.name AND a.atttypid=c.kind
        AND a.attnotnull AND NOT a.atthasdef AND NOT a.attisdropped
        AND a.attgenerated='' AND a.attidentity='' AND a.atttypmod=-1))
AND NOT EXISTS(SELECT 1 FROM foreign_keys f WHERE NOT EXISTS(
    SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
    JOIN pg_attribute b ON b.attrelid=c.confrelid AND b.attnum=c.confkey[1]
    WHERE c.conrelid=evidence AND c.confrelid=to_regclass('public.'||f.target)
      AND c.contype='f' AND c.convalidated AND c.confdeltype='r'
      AND NOT c.condeferrable AND cardinality(c.conkey)=1 AND cardinality(c.confkey)=1
      AND a.attname=f.column_name AND b.attname='id'))
AND EXISTS(SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
    WHERE c.conrelid=evidence AND c.contype='p' AND c.convalidated AND cardinality(c.conkey)=1 AND a.attname='specimen_id')
AND NOT EXISTS (
    SELECT 1 FROM triggers t WHERE NOT EXISTS (
        SELECT 1 FROM pg_trigger g JOIN pg_proc p ON p.oid=g.tgfoid
        WHERE g.tgrelid=to_regclass('public.'||t.relation) AND g.tgname=t.name
          AND p.oid=to_regprocedure('public.'||t.proc) AND NOT p.prosecdef AND p.proconfig IS NULL
          AND p.prorettype='trigger'::regtype AND p.provolatile='v' AND p.prokind='f'
          AND g.tgenabled IN ('O','A') AND g.tgtype=t.kind AND NOT g.tgisinternal
          AND g.tgdeferrable=t.deferred AND g.tginitdeferred=t.deferred
          AND g.tgargs=decode('','hex') AND g.tgqual IS NULL
          AND (g.tgconstraint<>0)=t.deferred
          AND (CASE WHEN t.relation IN ('lab_results','lab_specimens') THEN
              ARRAY(SELECT v FROM unnest(g.tgattr::smallint[]) v)=ARRAY[(SELECT a.attnum FROM pg_attribute a
                  WHERE a.attrelid=g.tgrelid AND a.attname=CASE WHEN t.relation='lab_results' THEN 'specimen_id' ELSE 'status' END
                    AND NOT a.attisdropped)]
              ELSE cardinality(g.tgattr::smallint[])=0 END)
    )) FROM layout
    "#).fetch_one(&mut **tx).await?;
    let applied: Option<(bool, Vec<u8>)> = if history {
        sqlx::query_as("SELECT success,checksum FROM public._sqlx_migrations WHERE version=$1")
            .bind(LABORATORY_SPECIMEN_REJECTIONS_BREAKING_EPOCH)
            .fetch_optional(&mut **tx)
            .await?
    } else {
        None
    };
    if !any && applied.is_none() {
        return Ok(previous);
    }
    let matching = applied.is_some_and(|(success, checksum)| {
        success && committed_checksum(LABORATORY_SPECIMEN_REJECTIONS_BREAKING_EPOCH, &checksum)
    });
    anyhow::ensure!(
        complete && matching && previous == CASH_SESSION_MOVEMENTS_BREAKING_EPOCH,
        "Database schema compatibility could not be confirmed."
    );
    let expected: std::collections::BTreeMap<_, _> =
        include_str!("../../../../migrations/202612100059_laboratory_specimen_rejections.sql",)
            .split("CREATE FUNCTION ")
            .skip(1)
            .map(|definition| {
                (
                    definition
                        .split('(')
                        .next()
                        .expect("migration function name"),
                    definition
                        .split("$$")
                        .nth(1)
                        .expect("migration function body"),
                )
            })
            .collect();
    let actual: Vec<(String, String)> = sqlx::query_as(
        "SELECT proname::text,prosrc FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname::text=ANY($1)",
    ).bind(expected.keys().copied().collect::<Vec<_>>()).fetch_all(&mut **tx).await?;
    anyhow::ensure!(
        actual.len() == expected.len()
            && actual.iter().all(|(name, body)| expected
                .get(name.as_str())
                .is_some_and(|expected| *expected == body.as_str())),
        "Database schema compatibility could not be confirmed."
    );
    Ok(LABORATORY_SPECIMEN_REJECTIONS_BREAKING_EPOCH)
}
