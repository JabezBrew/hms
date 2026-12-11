//! The price evaluator and financial provenance are part of runtime admission.
use super::{
    committed_checksum, DEPARTMENT_ROSTER_TEAMS_BREAKING_EPOCH,
    EFFECTIVE_SERVICE_PRICE_BREAKING_EPOCH,
};
use sqlx::{Postgres, Transaction};

const MIGRATION: &str =
    include_str!("../../../../migrations/202612100054_effective_service_price_versions.sql");

pub(super) async fn committed_epoch(
    tx: &mut Transaction<'_, Postgres>,
    history: bool,
    predecessor: i64,
) -> anyhow::Result<i64> {
    let applied: Option<(bool, Vec<u8>)> = if history {
        sqlx::query_as("SELECT success, checksum FROM public._sqlx_migrations WHERE version = $1")
            .bind(EFFECTIVE_SERVICE_PRICE_BREAKING_EPOCH)
            .fetch_optional(&mut **tx)
            .await?
    } else {
        None
    };
    let (has_objects, has_shape) = layout(tx).await?;
    match (applied, has_objects, has_shape) {
        (None, false, false) => Ok(predecessor),
        (Some((true, checksum)), true, true)
            if predecessor == DEPARTMENT_ROSTER_TEAMS_BREAKING_EPOCH
                && committed_checksum(EFFECTIVE_SERVICE_PRICE_BREAKING_EPOCH, &checksum)
                && exact_functions(tx).await? =>
        {
            Ok(EFFECTIVE_SERVICE_PRICE_BREAKING_EPOCH)
        }
        _ => anyhow::bail!("Database schema compatibility could not be confirmed."),
    }
}

async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    Ok(sqlx::query_as(
        r#"
WITH target AS (SELECT to_regclass('public.service_prices') AS prices),
columns(name,kind) AS (VALUES
    ('effective_from','date'::regtype),('effective_until','date'::regtype),
    ('baseline_price_id','uuid'::regtype),('published_by_user_id','uuid'::regtype),
    ('client_request_id','uuid'::regtype),('review_reason','text'::regtype)),
keys(name,unique_key,fields,options,predicate) AS (VALUES
    ('service_prices_baseline_key',true,ARRAY['facility_id','service_id','currency'], ARRAY[0,0,0]::smallint[], 'effective_from IS NULL'),
    ('service_prices_original_actor_request_key',true,ARRAY['facility_id','published_by_user_id','client_request_id'], ARRAY[0,0,0]::smallint[], 'effective_from IS NOT NULL'),
    ('service_prices_version_history_idx',false,ARRAY['facility_id','service_id','created_at','id'], ARRAY[0,0,3,3]::smallint[], 'effective_from IS NOT NULL')),
triggers(name,func,kind,deferred) AS (VALUES
    ('service_price_version_guard','public.protect_service_price_version()',31,false),
    ('service_price_version_truncate_guard','public.protect_service_price_version()',34,false),
    ('service_price_version_publication_day','public.confirm_service_price_start_day()',5,true)),
foreign_keys(name,fields,target,target_fields) AS (VALUES
    ('service_prices_baseline_price_id_fkey',ARRAY['baseline_price_id'],'public.service_prices',ARRAY['id']),
    ('service_price_version_author_fk',ARRAY['facility_id','published_by_user_id'],'public.users',ARRAY['facility_id','id'])),
shape(baseline,governed) AS (VALUES (
    'effective_fromISNULLANDeffective_untilISNULLANDbaseline_price_idISNULLANDpublished_by_user_idISNULLANDclient_request_idISNULLANDreview_reasonISNULL',
    'effective_fromISNOTNULLANDeffective_untilISNOTNULLANDbaseline_price_idISNOTNULLANDpublished_by_user_idISNOTNULLANDclient_request_idISNOTNULLANDreview_reasonISNOTNULL'
        || 'ANDeffective_until>effective_fromANDeffective_until-effective_from<=366ANDamount_minor>=0ANDamount_minor<=99999999999ANDactiveANDoctet_length(review_reason)>=1ANDoctet_length(review_reason)<=500'))
SELECT (
    EXISTS(SELECT 1 FROM pg_attribute a JOIN columns c ON c.name=a.attname WHERE a.attrelid=prices AND a.attnum>0 AND NOT a.attisdropped)
    OR EXISTS(SELECT 1 FROM keys k WHERE to_regclass('public.'||k.name) IS NOT NULL)
    OR EXISTS(SELECT 1 FROM pg_trigger g JOIN triggers t ON t.name=g.tgname)
    OR EXISTS(SELECT 1 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN
        ('protect_service_price_version','confirm_service_price_start_day','effective_service_prices'))
    OR EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid=prices AND c.conname IN
        ('service_price_version_shape','service_prices_nonoverlapping_versions','service_price_version_author_fk'))
    OR (prices IS NOT NULL AND NOT EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid=prices
        AND c.conname='service_prices_facility_id_service_id_currency_key'))
) AS has_objects, (
    prices IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM pg_index i WHERE i.indrelid=prices AND i.indisunique
        AND i.indpred IS NULL AND i.indexprs IS NULL AND i.indnkeyatts=3
        AND ARRAY(SELECT col.attname::text FROM unnest(i.indkey) WITH ORDINALITY n(num,ord)
            JOIN pg_attribute col ON col.attrelid=i.indrelid AND col.attnum=n.num ORDER BY n.ord)=ARRAY['facility_id','service_id','currency'])
    AND NOT EXISTS(SELECT 1 FROM columns c WHERE NOT EXISTS(SELECT 1 FROM pg_attribute a
        WHERE a.attrelid=prices AND a.attname=c.name AND a.atttypid=c.kind AND a.atttypmod=-1
          AND a.attnum>0 AND NOT a.attisdropped AND NOT a.attnotnull AND NOT a.atthasdef
          AND a.attgenerated='' AND a.attidentity=''))
    AND NOT EXISTS(SELECT 1 FROM keys k WHERE NOT EXISTS(SELECT 1 FROM pg_index i
        JOIN pg_class cls ON cls.oid=i.indexrelid JOIN pg_am am ON am.oid=cls.relam
        WHERE i.indrelid=prices AND i.indexrelid=to_regclass('public.'||k.name)
          AND am.amname='btree' AND i.indisvalid AND i.indisready AND i.indislive AND i.indimmediate
          AND i.indisunique=k.unique_key AND NOT i.indisprimary AND NOT i.indisexclusion AND i.indexprs IS NULL
          AND i.indnatts=cardinality(k.fields) AND i.indnkeyatts=cardinality(k.fields)
          AND pg_get_expr(i.indpred,i.indrelid,true)=k.predicate
          AND ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY n(num,ord)
              JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=n.num ORDER BY n.ord)=k.fields
          AND ARRAY(SELECT o FROM unnest(i.indoption) o)=k.options))
    AND NOT EXISTS(SELECT 1 FROM triggers t WHERE NOT EXISTS(SELECT 1 FROM pg_trigger g
        WHERE g.tgrelid=prices AND g.tgname=t.name AND g.tgfoid=to_regprocedure(t.func)
          AND g.tgtype=t.kind AND g.tgenabled IN ('O','A') AND NOT g.tgisinternal
          AND g.tgdeferrable=t.deferred AND g.tginitdeferred=t.deferred AND (g.tgconstraint<>0)=t.deferred
          AND g.tgargs=decode('','hex') AND cardinality(g.tgattr::smallint[])=0
          AND (CASE WHEN t.deferred THEN pg_get_triggerdef(g.oid,false) LIKE '%WHEN ((new.effective_from IS NOT NULL)) EXECUTE FUNCTION%'
                ELSE g.tgqual IS NULL END)))
    AND NOT EXISTS(SELECT 1 FROM foreign_keys f WHERE NOT EXISTS(SELECT 1 FROM pg_constraint c
        WHERE c.conrelid=prices AND c.conname=f.name AND c.contype='f' AND c.convalidated
          AND c.confrelid=to_regclass(f.target) AND c.confdeltype='r' AND c.confupdtype='a' AND NOT c.condeferrable
          AND ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY n(num,ord)
              JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=n.num ORDER BY n.ord)=f.fields
          AND ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY n(num,ord)
              JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=n.num ORDER BY n.ord)=f.target_fields))
    AND EXISTS(SELECT 1 FROM pg_constraint c CROSS JOIN shape s WHERE c.conrelid=prices AND c.conname='service_price_version_shape'
        AND c.contype='c' AND c.convalidated AND NOT c.connoinherit
        AND replace(translate(regexp_replace(pg_get_expr(c.conbin,c.conrelid,true),'::(bigint|integer)|[[:space:]]','','g'),'''',''),
                    '(effective_until-effective_from)','effective_until-effective_from') IN
            (s.baseline||'OR'||s.governed, '('||s.baseline||')OR'||s.governed,
             s.baseline||'OR('||s.governed||')', '('||s.baseline||')OR('||s.governed||')'))
    AND EXISTS(SELECT 1 FROM pg_constraint c JOIN pg_index i ON i.indexrelid=c.conindid
        JOIN pg_class cls ON cls.oid=i.indexrelid JOIN pg_am am ON am.oid=cls.relam
        WHERE c.conrelid=prices AND c.conname='service_prices_nonoverlapping_versions' AND c.contype='x'
          AND c.convalidated AND NOT c.condeferrable AND NOT c.condeferred
          AND i.indisexclusion AND i.indisvalid AND i.indisready AND i.indislive AND am.amname='gist'
          AND i.indnatts=4 AND i.indnkeyatts=4 AND pg_get_expr(i.indpred,i.indrelid,true)='effective_from IS NOT NULL'
          AND pg_get_indexdef(i.indexrelid,1,false)='facility_id'
          AND pg_get_indexdef(i.indexrelid,2,false)='service_id'
          AND pg_get_indexdef(i.indexrelid,3,false)='currency'
          AND pg_get_indexdef(i.indexrelid,4,false)='daterange(effective_from, effective_until, ''[)''::text)'
          AND ARRAY(SELECT op.oprname::text FROM unnest(c.conexclop) WITH ORDINALITY n(oid,ord)
              JOIN pg_operator op ON op.oid=n.oid AND op.oprnamespace='pg_catalog'::regnamespace ORDER BY n.ord)=ARRAY['=','=','=', '&&']::text[])
) AS has_shape FROM target
"#,
    ).fetch_one(&mut **tx).await?)
}

async fn exact_functions(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<bool> {
    let expected: std::collections::BTreeMap<_, _> = MIGRATION
        .split("CREATE FUNCTION ")
        .skip(1)
        .map(|definition| {
            (
                definition.split('(').next().unwrap(),
                definition.split("$$").nth(1).unwrap(),
            )
        })
        .collect();
    let actual: Vec<(String, String)> = sqlx::query_as(
        "SELECT p.proname::text,p.prosrc FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
         WHERE p.pronamespace='public'::regnamespace AND p.proname::text=ANY($1)
           AND p.prokind='f' AND p.proparallel='u' AND NOT p.prosecdef AND NOT p.proisstrict AND p.proconfig IS NULL
           AND ((p.proname='effective_service_prices' AND p.oid=to_regprocedure('public.effective_service_prices(uuid,uuid,date,text)')
                 AND p.proretset AND p.prorettype=to_regtype('public.service_prices') AND p.pronargdefaults=1
                 AND pg_get_expr(p.proargdefaults,'0'::oid)='NULL::text' AND p.provolatile='s' AND l.lanname='sql')
             OR (p.proname<>'effective_service_prices' AND NOT p.proretset AND p.prorettype='trigger'::regtype
                 AND p.pronargs=0 AND p.provolatile='v' AND l.lanname='plpgsql'))",
    ).bind(expected.keys().copied().collect::<Vec<_>>()).fetch_all(&mut **tx).await?;
    Ok(actual.len() == expected.len()
        && actual
            .into_iter()
            .all(|(name, body)| expected.get(name.as_str()) == Some(&body.as_str())))
}
