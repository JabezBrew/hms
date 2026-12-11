use sqlx::{Postgres, Transaction};

const CONSENT_MIGRATION: &str =
    include_str!("../../../../migrations/202612100072_patient_consent_commands.sql");

pub(super) async fn layouts(
    tx: &mut Transaction<'_, Postgres>,
) -> anyhow::Result<((bool, bool), (bool, bool), (bool, bool))> {
    let immutable_body = CONSENT_MIGRATION
        .split_once("CREATE FUNCTION patient_consent_command_immutable()")
        .and_then(|(_, definition)| definition.split("$$").nth(1))
        .ok_or_else(|| anyhow::anyhow!("Missing consent command guard definition"))?;
    let (
        contact_present,
        contact_ready,
        expiry_present,
        expiry_ready,
        consent_present,
        consent_ready,
    ) = sqlx::query_as(LAYOUT)
        .bind(immutable_body)
        .fetch_one(&mut **tx)
        .await?;
    Ok((
        (contact_present, contact_ready),
        (expiry_present, expiry_ready),
        (consent_present, consent_ready),
    ))
}

const LAYOUT: &str = r#"
WITH targets AS (
    SELECT to_regclass('public.patient_contact_details') AS contact,
           to_regclass('public.patient_consent_commands') AS commands,
           to_regclass('public.consent_grants') AS grants,
           to_regclass('public.audit_export_results') AS exports
),
required_columns(workflow, relation, name, data_type, typmod, required, default_value) AS (
    SELECT 'contact', contact, f.* FROM targets CROSS JOIN (VALUES
        ('patient_id', 'uuid'::regtype, -1, true, NULL::text),
        ('facility_id', 'uuid'::regtype, -1, true, NULL),
        ('version', 'uuid'::regtype, -1, true, NULL),
        ('email', 'varchar'::regtype, 254 + 4, false, NULL),
        ('phone_number', 'varchar'::regtype, 64 + 4, false, NULL),
        ('address_line1', 'varchar'::regtype, 200 + 4, false, NULL),
        ('address_line2', 'varchar'::regtype, 200 + 4, false, NULL),
        ('city', 'varchar'::regtype, 100 + 4, false, NULL),
        ('state', 'varchar'::regtype, 100 + 4, false, NULL),
        ('postal_code', 'varchar'::regtype, 32 + 4, false, NULL),
        ('country', 'varchar'::regtype, 100 + 4, false, NULL),
        ('emergency_contact_name', 'varchar'::regtype, 100 + 4, false, NULL),
        ('emergency_contact_phone', 'varchar'::regtype, 64 + 4, false, NULL),
        ('emergency_contact_relationship', 'varchar'::regtype, 100 + 4, false, NULL)
    ) f
    UNION ALL SELECT 'consent', commands, f.* FROM targets CROSS JOIN (VALUES
        ('facility_id', 'uuid'::regtype, -1, true, NULL::text),
        ('patient_id', 'uuid'::regtype, -1, true, NULL),
        ('grant_id', 'uuid'::regtype, -1, true, NULL),
        ('actor_user_id', 'uuid'::regtype, -1, true, NULL),
        ('request_id', 'uuid'::regtype, -1, true, NULL),
        ('payload_digest', 'bytea'::regtype, -1, true, NULL),
        ('receipt', 'jsonb'::regtype, -1, true, NULL),
        ('created_at', 'timestamptz'::regtype, -1, true, 'clock_timestamp()')
    ) f
),
required_keys(workflow, relation, kind, columns, reference, ref_columns) AS (
    SELECT 'contact', contact, 'p', ARRAY['patient_id'], NULL::regclass, NULL::text[] FROM targets
    UNION ALL SELECT 'contact', contact, 'f', ARRAY['facility_id','patient_id'],
        to_regclass('public.patients'), ARRAY['facility_id','id'] FROM targets
    UNION ALL SELECT 'consent', commands, 'p', ARRAY['facility_id','actor_user_id','request_id'],
        NULL, NULL FROM targets
    UNION ALL SELECT 'consent', commands, 'f', ARRAY['facility_id','patient_id','grant_id'],
        grants, ARRAY['facility_id','patient_id','id'] FROM targets
),
required_indexes(workflow, relation, index_oid, unique_key, columns) AS (
    SELECT 'expiry', exports, to_regclass('public.audit_export_results_expiry_idx'), false,
        ARRAY['expires_at','facility_id','actor_user_id','request_id'] FROM targets
    UNION ALL SELECT 'consent', grants, to_regclass('public.consent_grants_facility_patient_identity_idx'),
        true, ARRAY['facility_id','patient_id','id'] FROM targets
    UNION ALL SELECT 'consent', commands, to_regclass('public.patient_consent_commands_grant_idx'),
        false, ARRAY['facility_id','patient_id','grant_id'] FROM targets
),
required_triggers(name, events) AS (VALUES
    ('patient_consent_command_immutable', 27),
    ('patient_consent_command_no_truncate', 34)
),
required_consent_checks(accepted) AS (VALUES
    (ARRAY[$check$request_id<>'00000000-0000-0000-0000-000000000000'::uuid$check$]),
    (ARRAY['octet_lengthpayload_digest=32']),
    (ARRAY[$check$jsonb_typeofreceipt='object'::text$check$]),
    (ARRAY[
        $check$NOTreceipt->>'request_id'::textISDISTINCTFROMrequest_id::text$check$,
        $check$receipt->>'request_id'::textISNOTDISTINCTFROMrequest_id::text$check$
    ]),
    (ARRAY[
        $check$NOTreceipt#>>'{grant,id}'::text[]ISDISTINCTFROMgrant_id::text$check$,
        $check$receipt#>>'{grant,id}'::text[]ISNOTDISTINCTFROMgrant_id::text$check$
    ])
),
relations_ready AS (
    SELECT e.workflow
    FROM targets CROSS JOIN LATERAL (
        VALUES ('contact', contact), ('consent', commands)
    ) e(workflow, relation)
    JOIN pg_class c ON c.oid=e.relation
    WHERE c.relkind='r' AND c.relpersistence='p' AND NOT c.relispartition
      AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity
      AND NOT EXISTS (SELECT 1 FROM pg_inherits h WHERE h.inhrelid=c.oid OR h.inhparent=c.oid)
      AND (SELECT count(*) FROM pg_attribute a
           WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)
          = (SELECT count(*) FROM required_columns f WHERE f.workflow=e.workflow)
      AND NOT EXISTS (SELECT 1 FROM required_columns f WHERE f.workflow=e.workflow AND NOT EXISTS (
          SELECT 1 FROM pg_attribute a
          LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
          WHERE a.attrelid=f.relation AND a.attname=f.name
            AND a.atttypid=f.data_type AND a.atttypmod=f.typmod AND a.attnotnull=f.required
            AND NOT a.attisdropped AND a.attgenerated='' AND a.attidentity=''
            AND pg_get_expr(d.adbin,d.adrelid) IS NOT DISTINCT FROM f.default_value
      ))
      AND NOT EXISTS (SELECT 1 FROM required_keys f WHERE f.workflow=e.workflow AND NOT EXISTS (
          SELECT 1 FROM pg_constraint k
          WHERE k.conrelid=f.relation AND k.contype::text=f.kind AND k.convalidated AND k.conislocal
            AND NOT k.condeferrable AND NOT k.condeferred AND k.conparentid=0
            AND ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY v(num,ord)
                JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=v.num ORDER BY v.ord)=f.columns
            AND ((f.kind='p' AND EXISTS (
                    SELECT 1 FROM pg_index i WHERE i.indexrelid=k.conindid AND i.indisprimary
                      AND i.indisunique AND i.indimmediate AND i.indisvalid AND i.indisready AND i.indislive
                      AND i.indpred IS NULL AND i.indexprs IS NULL
                ))
                OR (f.kind='f' AND k.confrelid=f.reference
                    AND k.confdeltype='r' AND k.confupdtype='a' AND k.confmatchtype='s'
                    AND ARRAY(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY v(num,ord)
                        JOIN pg_attribute a ON a.attrelid=k.confrelid AND a.attnum=v.num ORDER BY v.ord)
                        =f.ref_columns
                    AND (SELECT count(*) FROM pg_trigger t WHERE t.tgconstraint=k.oid
                        AND t.tgisinternal AND t.tgenabled IN ('O','A'))=4))
      ))
),
index_layouts AS (
    SELECT e.workflow, e.index_oid IS NOT NULL AS present, EXISTS (
        SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_am m ON m.oid=c.relam
        WHERE i.indexrelid=e.index_oid AND i.indrelid=e.relation AND m.amname='btree' AND c.relkind='i'
          AND i.indisunique=e.unique_key AND NOT i.indisprimary AND i.indimmediate
          AND i.indisvalid AND i.indisready AND i.indislive
          AND i.indnkeyatts=cardinality(e.columns) AND i.indnatts=i.indnkeyatts
          AND i.indpred IS NULL AND i.indexprs IS NULL
          AND 0=ALL(i.indoption::smallint[])
          AND ARRAY(SELECT pg_get_indexdef(i.indexrelid,k,true)
              FROM generate_series(1,i.indnkeyatts::integer) k)=e.columns
    ) AS complete
    FROM required_indexes e
)
SELECT contact IS NOT NULL,
       EXISTS (SELECT 1 FROM relations_ready WHERE workflow='contact'),
       (SELECT present FROM index_layouts WHERE workflow='expiry'),
       (SELECT complete FROM index_layouts WHERE workflow='expiry'),
       commands IS NOT NULL
           OR EXISTS (SELECT 1 FROM index_layouts WHERE workflow='consent' AND present)
           OR EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
                      AND p.proname='patient_consent_command_immutable')
           OR EXISTS (SELECT 1 FROM required_triggers e JOIN pg_trigger t ON t.tgname=e.name
                      JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace='public'::regnamespace),
       EXISTS (SELECT 1 FROM relations_ready WHERE workflow='consent')
           AND NOT EXISTS (SELECT 1 FROM index_layouts WHERE workflow='consent' AND NOT complete)
           AND NOT EXISTS (SELECT 1 FROM required_consent_checks e WHERE NOT EXISTS (
               SELECT 1 FROM pg_constraint c WHERE c.conrelid=commands
                 AND c.contype='c' AND c.convalidated AND c.conislocal AND NOT c.connoinherit
                 AND regexp_replace(pg_get_expr(c.conbin,c.conrelid),'[[:space:]()]','','g')=ANY(e.accepted)
           ))
           AND EXISTS (SELECT 1 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
               WHERE p.oid=to_regprocedure('public.patient_consent_command_immutable()')
                 AND p.prorettype='trigger'::regtype AND l.lanname='plpgsql'
                 AND p.prokind='f' AND p.provolatile='v' AND p.proparallel='u'
                 AND NOT p.prosecdef AND NOT p.proisstrict AND NOT p.proretset
                 AND p.proconfig IS NULL AND p.prosrc=$1
           )
           AND NOT EXISTS (SELECT 1 FROM required_triggers e WHERE NOT EXISTS (
               SELECT 1 FROM pg_trigger g WHERE g.tgrelid=commands AND g.tgname=e.name
                 AND g.tgfoid=to_regprocedure('public.patient_consent_command_immutable()')
                 AND g.tgtype=e.events AND g.tgenabled IN ('O','A')
                 AND NOT g.tgisinternal AND NOT g.tgdeferrable AND NOT g.tginitdeferred
                 AND g.tgconstraint=0 AND g.tgparentid=0 AND g.tgnargs=0
                 AND g.tgqual IS NULL AND g.tgoldtable IS NULL AND g.tgnewtable IS NULL
                 AND cardinality(g.tgattr::smallint[])=0
           ))
FROM targets
"#;
