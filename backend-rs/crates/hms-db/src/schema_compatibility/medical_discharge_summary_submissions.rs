use super::{
    committed_checksum, LABORATORY_SPECIMEN_REJECTIONS_BREAKING_EPOCH,
    MEDICAL_DISCHARGE_SUMMARY_SUBMISSIONS_BREAKING_EPOCH,
};
use sqlx::{Postgres, Transaction};

const MIGRATION: &str =
    include_str!("../../../../migrations/202612100060_medical_discharge_summary_submissions.sql");
const NOTE_GOVERNANCE: &str =
    include_str!("../../../../migrations/202610160017_clinical_note_governance.sql");

pub(super) async fn committed_epoch(
    tx: &mut Transaction<'_, Postgres>,
    history: bool,
    predecessor: i64,
) -> anyhow::Result<i64> {
    let layout: (bool, bool, bool) = sqlx::query_as(
        r#"
        WITH targets AS (
            SELECT to_regclass('public.medical_discharge_summary_submissions') AS submissions,
                   to_regclass('public.legacy_medical_discharge_summary_evidence') AS legacy
        ), expected_trigger(relation, name, handler, events) AS (
            VALUES ('medical_discharge_summary_submissions', 'medical_discharge_summary_submission_scope', 'medical_discharge_summary_submission_scope()', 7),
                   ('medical_discharge_summary_submissions', 'medical_discharge_summary_submission_immutable', 'clinical_note_evidence_immutable()', 58),
                   ('legacy_medical_discharge_summary_evidence', 'legacy_medical_discharge_summary_evidence_immutable', 'clinical_note_evidence_immutable()', 62)
        )
        SELECT submissions IS NOT NULL OR legacy IS NOT NULL OR EXISTS (
            SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
              AND proname IN ('medical_discharge_summary_submission_scope', 'medical_discharge_summary_clearance')
        ),
        submissions IS NOT NULL AND legacy IS NOT NULL,
        NOT EXISTS (SELECT 1 FROM expected_trigger e WHERE NOT EXISTS (
            SELECT 1 FROM pg_trigger t
            WHERE t.tgrelid=to_regclass('public.'||e.relation) AND t.tgname=e.name
              AND t.tgfoid=to_regprocedure('public.'||e.handler) AND t.tgtype=e.events
              AND NOT t.tgisinternal AND NOT t.tgdeferrable AND NOT t.tginitdeferred
              AND t.tgenabled IN ('O','A') AND t.tgqual IS NULL AND t.tgnargs=0
        )) FROM targets
        "#,
    )
    .fetch_one(&mut **tx)
    .await?;
    let epoch = MEDICAL_DISCHARGE_SUMMARY_SUBMISSIONS_BREAKING_EPOCH;
    let migration: Option<(bool, Vec<u8>)> = if history {
        sqlx::query_as("SELECT success,checksum FROM public._sqlx_migrations WHERE version=$1")
            .bind(epoch)
            .fetch_optional(&mut **tx)
            .await?
    } else {
        None
    };
    match (migration, layout) {
        (None, (false, false, false)) => Ok(predecessor),
        (Some((true, checksum)), (true, true, true))
            if predecessor == LABORATORY_SPECIMEN_REJECTIONS_BREAKING_EPOCH
                && committed_checksum(epoch, &checksum)
                && function_bodies_match(tx).await? =>
        {
            Ok(epoch)
        }
        _ => anyhow::bail!("Database schema compatibility could not be confirmed."),
    }
}

async fn function_bodies_match(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<bool> {
    const FUNCTIONS: [(&str, &str); 3] = [
        ("medical_discharge_summary_submission_scope", MIGRATION),
        ("medical_discharge_summary_clearance", MIGRATION),
        ("clinical_note_evidence_immutable", NOTE_GOVERNANCE),
    ];
    let mut expected = std::collections::BTreeMap::new();
    for (name, migration) in FUNCTIONS {
        let Some(body) = migration
            .split_once(&format!("CREATE FUNCTION {name}("))
            .and_then(|(_, definition)| definition.split("$$").nth(1))
        else {
            return Ok(false);
        };
        expected.insert(name, body);
    }
    let actual: Vec<(String, String)> = sqlx::query_as(
        r#"
        SELECT p.proname::text, p.prosrc FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
        WHERE p.pronamespace='public'::regnamespace AND p.proname::text=ANY($1)
          AND p.prokind='f' AND NOT p.prosecdef AND NOT p.proisstrict AND p.proconfig IS NULL
          AND NOT p.proretset AND p.proparallel='u'
          AND ((p.proname='medical_discharge_summary_clearance'
                AND p.oid=to_regprocedure('public.medical_discharge_summary_clearance(uuid,uuid,uuid,uuid,uuid,uuid)')
                AND p.prorettype='timestamptz'::regtype AND p.provolatile='s' AND l.lanname='sql')
               OR (p.proname<>'medical_discharge_summary_clearance' AND p.pronargs=0
                   AND p.prorettype='trigger'::regtype AND p.provolatile='v' AND l.lanname='plpgsql'))
        "#,
    )
    .bind(expected.keys().copied().collect::<Vec<_>>())
    .fetch_all(&mut **tx)
    .await?;
    Ok(actual.len() == expected.len()
        && actual
            .iter()
            .all(|(name, body)| expected.get(name.as_str()) == Some(&body.as_str())))
}
