use super::{
    committed_checksum, CLINICAL_NOTE_TEMPLATE_GOVERNANCE_BREAKING_EPOCH,
    STOCK_TRANSFER_CUSTODY_BREAKING_EPOCH,
};
use sqlx::{Postgres, Transaction};

pub(super) async fn committed_epoch(
    tx: &mut Transaction<'_, Postgres>,
    history: bool,
    predecessor: i64,
) -> anyhow::Result<i64> {
    let (any, complete): (bool, bool) = sqlx::query_as(r#"
WITH objects AS (
  SELECT to_regclass('public.clinical_note_templates') root,
    to_regclass('public.clinical_note_template_commands') commands,
    to_regclass('public.clinical_note_template_proposals') proposals,
    to_regclass('public.clinical_note_template_open_proposal_idx') open_index
), visibility AS (
  SELECT a.attnum, a.attnotnull AND a.atttypid='text'::regtype AND a.atttypmod=-1
    AND a.attgenerated='' AND a.attidentity='' AND a.atthasdef
    AND pg_get_expr(d.adbin,d.adrelid)='''facility_shared''::text' AS valid
  FROM objects o JOIN pg_attribute a ON a.attrelid=o.root
  LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
  WHERE a.attname='visibility' AND a.attnum>0 AND NOT a.attisdropped
), proposal_columns(name,kind,required) AS (VALUES
  ('id','uuid'::regtype,true),('facility_id','uuid'::regtype,true),('template_id','uuid'::regtype,true),
  ('base_revision_id','uuid'::regtype,true),('title','text'::regtype,true),('note_type','text'::regtype,true),
  ('body_template','text'::regtype,true),('is_active','bool'::regtype,true),('change_summary','text'::regtype,true),
  ('created_by_user_id','uuid'::regtype,true),('created_at','timestamptz'::regtype,true),
  ('submitted_by_user_id','uuid'::regtype,false),('submitted_at','timestamptz'::regtype,false),
  ('resolved_by_user_id','uuid'::regtype,false),('resolved_at','timestamptz'::regtype,false),
  ('resolution','text'::regtype,false),('published_revision_id','uuid'::regtype,false)
), trigger_layout(relation,name,fn,kind,column_specific) AS (
  SELECT root,'clinical_note_template_visibility_immutable','clinical_note_template_visibility_immutable()',19,true FROM objects UNION ALL
  SELECT proposals,'clinical_note_template_proposal_transition','clinical_note_template_proposal_transition()',31,false FROM objects UNION ALL
  SELECT proposals,'clinical_note_template_proposal_no_truncate','clinical_note_evidence_immutable()',34,false FROM objects
), proposal_checks(expression) AS (VALUES
  ('((length(body_template) >= 1) AND (length(body_template) <= 20000))'),
  ('(length(change_summary) <= 500)'),
  ('((submitted_by_user_id IS NULL) = (submitted_at IS NULL))'),
  ('((resolved_by_user_id IS NULL) = (resolved_at IS NULL))'),
  ('((resolution IS NULL) = (resolved_at IS NULL))'),
  ('((NOT (resolution IS DISTINCT FROM ''published''::text)) = (published_revision_id IS NOT NULL))'),
  ('((published_revision_id IS NULL) OR (submitted_at IS NOT NULL))'),
  ('(note_type = ANY (ARRAY[''doctor_note''::text, ''nursing_note''::text, ''allied_health_note''::text]))'),
  ('((resolution IS NULL) OR (resolution = ANY (ARRAY[''withdrawn''::text, ''published''::text])))'),
  ('((length(title) >= 1) AND (length(title) <= 160))')
), proposal_fks(subject,target) AS (VALUES
  ('template_id','clinical_note_templates'),('base_revision_id','clinical_note_template_revisions'),
  ('published_revision_id','clinical_note_template_revisions'),('created_by_user_id','users'),
  ('submitted_by_user_id','users'),('resolved_by_user_id','users')
), command_check AS (
  SELECT c.convalidated AND c.contype='c' AND NOT c.connoinherit AS valid,
    pg_get_expr(c.conbin,c.conrelid) AS expression
  FROM objects o JOIN pg_constraint c ON c.conrelid=o.commands
  WHERE c.conname='clinical_note_template_commands_command_kind_check'
)
SELECT (o.proposals IS NOT NULL OR o.open_index IS NOT NULL OR EXISTS(SELECT 1 FROM visibility)
  OR EXISTS(SELECT 1 FROM command_check c WHERE c.expression LIKE '%propose%')
  OR EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid=o.root AND c.conname='clinical_note_template_visibility_check')
  OR to_regprocedure('public.clinical_note_template_proposal_transition()') IS NOT NULL
  OR to_regprocedure('public.clinical_note_template_visibility_immutable()') IS NOT NULL
  OR EXISTS(SELECT 1 FROM pg_trigger g WHERE NOT g.tgisinternal AND g.tgname IN(SELECT name FROM trigger_layout))),
(o.proposals IS NOT NULL AND COALESCE((SELECT valid FROM visibility),false)
  AND EXISTS(SELECT 1 FROM command_check c WHERE c.valid AND c.expression=
      '(command_kind = ANY (ARRAY[''record''::text, ''change''::text, ''propose''::text, ''submit''::text, ''publish''::text, ''withdraw''::text]))')
  AND EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid=o.root AND c.conname='clinical_note_template_visibility_check'
      AND c.contype='c' AND c.convalidated AND NOT c.connoinherit AND pg_get_expr(c.conbin,c.conrelid)=
      '((visibility = ''facility_shared''::text) OR ((visibility = ''private''::text) AND (owner_user_id IS NOT NULL)))')
  AND EXISTS(SELECT 1 FROM pg_class c WHERE c.oid=o.proposals AND c.relkind='r' AND c.relpersistence='p')
  AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid=o.proposals AND a.attnum>0 AND NOT a.attisdropped)=17
  AND NOT EXISTS(SELECT 1 FROM proposal_columns p WHERE NOT EXISTS(SELECT 1 FROM pg_attribute a
     WHERE a.attrelid=o.proposals AND a.attname=p.name AND a.atttypid=p.kind AND a.attnotnull=p.required
       AND a.atttypmod=-1 AND a.attnum>0 AND NOT a.attisdropped AND a.attgenerated='' AND a.attidentity=''))
  AND EXISTS(SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
    WHERE c.conrelid=o.proposals AND c.contype='p' AND c.convalidated AND NOT c.condeferrable
      AND cardinality(c.conkey)=1 AND a.attname='id')
  AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid=o.proposals AND c.contype='f')=6
  AND NOT EXISTS(SELECT 1 FROM proposal_fks f WHERE NOT EXISTS(SELECT 1 FROM pg_constraint c
    JOIN pg_attribute a1 ON a1.attrelid=c.conrelid AND a1.attnum=c.conkey[1] AND a1.attname='facility_id'
    JOIN pg_attribute a2 ON a2.attrelid=c.conrelid AND a2.attnum=c.conkey[2] AND a2.attname=f.subject
    JOIN pg_attribute b1 ON b1.attrelid=c.confrelid AND b1.attnum=c.confkey[1] AND b1.attname='facility_id'
    JOIN pg_attribute b2 ON b2.attrelid=c.confrelid AND b2.attnum=c.confkey[2] AND b2.attname='id'
    WHERE c.conrelid=o.proposals AND c.confrelid=to_regclass('public.'||f.target) AND c.contype='f'
      AND c.convalidated AND NOT c.condeferrable AND c.confdeltype='r' AND c.confupdtype='a'
      AND c.confmatchtype='s' AND cardinality(c.conkey)=2 AND cardinality(c.confkey)=2))
  AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid=o.proposals AND c.contype='c')=10
  AND NOT EXISTS(SELECT 1 FROM proposal_checks p WHERE NOT EXISTS(SELECT 1 FROM pg_constraint c
    WHERE c.conrelid=o.proposals AND c.contype='c' AND c.convalidated AND NOT c.connoinherit
      AND pg_get_expr(c.conbin,c.conrelid)=p.expression))
  AND EXISTS(SELECT 1 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
    WHERE a.attrelid=o.proposals AND a.attname='created_at' AND pg_get_expr(d.adbin,d.adrelid)='clock_timestamp()')
  AND (SELECT count(*) FROM pg_attrdef d WHERE d.adrelid=o.proposals)=1
  AND EXISTS(SELECT 1 FROM pg_index i WHERE i.indexrelid=o.open_index AND i.indrelid=o.proposals
    AND i.indisunique AND i.indisvalid AND i.indisready AND i.indislive AND i.indnatts=2 AND i.indnkeyatts=2
    AND i.indkey[0]=(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid=o.proposals AND a.attname='facility_id')
    AND i.indkey[1]=(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid=o.proposals AND a.attname='template_id')
    AND pg_get_expr(i.indpred,i.indrelid)='(resolved_at IS NULL)')
  AND NOT EXISTS(SELECT 1 FROM trigger_layout t WHERE NOT EXISTS(SELECT 1 FROM pg_trigger g
    WHERE g.tgrelid=t.relation AND g.tgname=t.name AND g.tgfoid=to_regprocedure('public.'||t.fn)
      AND g.tgtype=t.kind AND g.tgenabled IN ('O','A') AND NOT g.tgisinternal AND NOT g.tgdeferrable
      AND g.tgqual IS NULL AND g.tgnargs=0 AND g.tgconstraint=0
      AND CASE WHEN t.column_specific THEN g.tgattr[0]=(SELECT attnum FROM visibility)
        AND cardinality(g.tgattr::smallint[])=1 ELSE cardinality(g.tgattr::smallint[])=0 END)))
FROM objects o
"#).fetch_one(&mut **tx).await?;
    let migration = CLINICAL_NOTE_TEMPLATE_GOVERNANCE_BREAKING_EPOCH;
    let applied: Option<(bool, Vec<u8>)> = if history {
        sqlx::query_as("SELECT success,checksum FROM public._sqlx_migrations WHERE version=$1")
            .bind(migration)
            .fetch_optional(&mut **tx)
            .await?
    } else {
        None
    };
    match (applied, any, complete) {
        (None, false, false) => Ok(predecessor),
        (Some((true, checksum)), true, true)
            if predecessor == STOCK_TRANSFER_CUSTODY_BREAKING_EPOCH
                && committed_checksum(migration, &checksum)
                && exact_bodies(tx).await? =>
        {
            Ok(migration)
        }
        _ => anyhow::bail!("Database schema compatibility could not be confirmed."),
    }
}

async fn exact_bodies(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<bool> {
    let source =
        include_str!("../../../../migrations/202612100042_clinical_note_template_governance.sql");
    for definition in source.split("CREATE FUNCTION ").skip(1) {
        let name = definition.split('(').next().expect("function name");
        let expected = definition.split("$$").nth(1).expect("function body");
        let actual: Option<String> = sqlx::query_scalar("SELECT p.prosrc FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure($1) AND p.prorettype='trigger'::regtype AND p.prokind='f' AND p.provolatile='v' AND NOT p.prosecdef AND NOT p.proisstrict AND p.proconfig IS NULL AND l.lanname='plpgsql'")
            .bind(format!("public.{name}()")).fetch_optional(&mut **tx).await?;
        if actual.as_deref() != Some(expected) {
            return Ok(false);
        }
    }
    Ok(true)
}
