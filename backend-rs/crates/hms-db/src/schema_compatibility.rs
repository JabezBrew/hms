//! Read-only deployment compatibility metadata. Never returns database identity.
mod appointment_series_schedules;
mod appointment_types;
mod audit_exports;
mod billing_catalog_metadata;
mod cash_session_movements;
mod chronicle_access_policy;
mod clinical_note_template_governance;
mod configured_chart_discontinuation_reason;
mod controlled_stock_reconciliation;
mod department_roster_draft_supersession;
mod department_roster_teams;
mod discharge_cancellation_evidence;
mod insurance_record_lifecycle;
mod inventory_categories;
mod inventory_items;
mod inventory_partial_purchase_deliveries;
mod inventory_suppliers;
mod laboratory_catalog;
mod laboratory_catalog_configuration;
mod laboratory_catalog_values;
mod laboratory_order_panel_provenance;
mod laboratory_ordered_definition;
mod laboratory_panel_membership;
mod laboratory_specimen_rejections;
mod laboratory_test_definitions;
mod medical_discharge_summary_submissions;
mod referral_destinations;
use crate::PgPool;
use sqlx::{migrate::Migrate, Acquire, Postgres, Transaction};

mod organization_units;
mod patient_workflow_layouts;
mod payment_command_identity;
mod published_team_roster_amendments;
mod realtime_notifications;
mod referral_consultations;
mod service_price_versions;
mod service_write_guards;
mod staff_service_assignments;
mod stock_transfer_custody;
mod stock_transfer_exceptions;
mod storage_locations;
mod ward_moves;
mod ward_primary_teams;

pub const TREATMENT_WINDOWS_BREAKING_EPOCH: i64 = 202610170023;
/// Earlier runtimes expose protected response bodies and bypass governed writes.
pub const REFERRAL_RESPONSES_BREAKING_EPOCH: i64 = 202610170024;
/// Earlier runtimes bypass placement evidence and effective nursing-task routing.
pub const ADMISSION_MOVES_BREAKING_EPOCH: i64 = 202610170025;
/// Earlier runtimes do not preserve consultation and encounter identity.
pub const REFERRAL_CONSULTATIONS_BREAKING_EPOCH: i64 = 202610170026;
/// Earlier runtimes bypass governed organization unit maintenance.
pub const ORGANIZATION_UNITS_BREAKING_EPOCH: i64 = 202610170027;
/// Earlier runtimes bypass governed location maintenance and reference publication.
pub const STORAGE_LOCATIONS_BREAKING_EPOCH: i64 = 202610170028;
pub const APPOINTMENT_TYPES_BREAKING_EPOCH: i64 = 202610180029;
/// Earlier runtimes bypass governed catalog corrections and retained item references.
pub const INVENTORY_ITEMS_BREAKING_EPOCH: i64 = 202610300030;
/// Earlier runtimes do not preserve governed category and parent publication.
pub const INVENTORY_CATEGORIES_BREAKING_EPOCH: i64 = 202610310031;
/// Earlier runtimes bypass governed supplier metadata and reference publication.
pub const INVENTORY_SUPPLIERS_BREAKING_EPOCH: i64 = 202611020032;
/// Earlier runtimes admit incomplete/unavailable lab selections and bypass catalog governance.
pub const LABORATORY_CATALOG_BREAKING_EPOCH: i64 = 202611030033;
/// Earlier runtimes do not preserve ordered definition facts or append-only bindings.
pub const LABORATORY_ORDERED_DEFINITION_BREAKING_EPOCH: i64 = 202611040034;
/// Earlier runtimes bypass governed facility test definition commands.
pub const LABORATORY_TEST_DEFINITIONS_BREAKING_EPOCH: i64 = 202611050035;
/// Earlier runtimes cannot preserve the new transfer custody lifecycle.
pub const STOCK_TRANSFER_CUSTODY_BREAKING_EPOCH: i64 = 202612100036;
/// Earlier runtimes cannot apply private-template visibility to existing reads.
pub const CLINICAL_NOTE_TEMPLATE_GOVERNANCE_BREAKING_EPOCH: i64 = 202612100042;
/// Earlier runtimes cannot interpret controlled-stock reconciliation evidence.
pub const CONTROLLED_STOCK_RECONCILIATION_BREAKING_EPOCH: i64 = 202612100043;
/// Earlier runtimes cannot preserve whole-team publication and coverage.
pub const DEPARTMENT_ROSTER_TEAMS_BREAKING_EPOCH: i64 = 202612100053;
/// Earlier runtimes cannot select the effective service price at invoice issue.
pub const EFFECTIVE_SERVICE_PRICE_BREAKING_EPOCH: i64 = 202612100054;
/// Earlier runtimes cannot interpret isolated transfer custody or verified returns.
pub const STOCK_TRANSFER_EXCEPTIONS_BREAKING_EPOCH: i64 = 202612100055;
/// Earlier runtimes cannot distinguish superseded shift history from live claims.
pub const DEPARTMENT_ROSTER_DRAFT_SUPERSESSION_BREAKING_EPOCH: i64 = 202612100057;
/// Earlier runtimes would omit cash movements from the expected cash balance.
pub const CASH_SESSION_MOVEMENTS_BREAKING_EPOCH: i64 = 202612100058;
/// Earlier runtimes cannot enforce the rejected-specimen lifecycle.
pub const LABORATORY_SPECIMEN_REJECTIONS_BREAKING_EPOCH: i64 = 202612100059;
/// Previous runtimes cannot enforce exact retained medical discharge summary clearance.
pub const MEDICAL_DISCHARGE_SUMMARY_SUBMISSIONS_BREAKING_EPOCH: i64 = 202612100060;
/// Published practitioner coverage moves to amendment-aware windows.
pub const PUBLISHED_TEAM_ROSTER_AMENDMENTS_BREAKING_EPOCH: i64 = 202612100061;
/// Legacy admission receipts cannot decode the new team review pair.
pub const ADMISSION_PRIMARY_TEAMS_BREAKING_EPOCH: i64 = 202612100062;
pub const LABORATORY_CATALOG_VALUES_BREAKING_EPOCH: i64 = 202612100063;
pub const INSURANCE_RECORD_LIFECYCLE_BREAKING_EPOCH: i64 = 202612100064;
pub const AUDIT_EXPORTS_BREAKING_EPOCH: i64 = 202612100065;
pub const APPOINTMENT_SERIES_SCHEDULES_BREAKING_EPOCH: i64 = 202612100066;
pub const LABORATORY_ORDER_PANEL_PROVENANCE_BREAKING_EPOCH: i64 = 202612100067;
pub const INVENTORY_PARTIAL_PURCHASE_DELIVERIES_BREAKING_EPOCH: i64 = 202612100068;
pub const BILLING_CATALOG_METADATA_BREAKING_EPOCH: i64 = 202612100069;
pub const PATIENT_CONTACT_DETAILS_BREAKING_EPOCH: i64 = 202612100070;
pub const AUDIT_EXPORT_EXPIRY_CLEANUP_BREAKING_EPOCH: i64 = 202612100071;
pub const PATIENT_CONSENT_COMMANDS_BREAKING_EPOCH: i64 = 202612100072;
pub const CONFIGURED_CHART_DISCONTINUATION_REASON_BREAKING_EPOCH: i64 = 202612100073;
pub const PAYMENT_COMMAND_IDENTITY_BREAKING_EPOCH: i64 = 202612100074;
pub const DISCHARGE_CANCELLATION_EVIDENCE_BREAKING_EPOCH: i64 = 202612100075;
pub const REFERRAL_DESTINATIONS_BREAKING_EPOCH: i64 = 202612100076;
pub const DISCHARGE_BILLING_REVIEW_BREAKING_EPOCH: i64 = 202612110077;
/// Notification-driven readers must not stop sampling with missing producers.
pub const REALTIME_NOTIFICATIONS_BREAKING_EPOCH: i64 = 202612160078;
pub const PASSWORD_WITNESS_BREAKING_EPOCH: i64 = 202612170081;
pub const SERVICE_WRITE_GUARDS_BREAKING_EPOCH: i64 = 202612170082;
pub const STAFF_SERVICE_ASSIGNMENTS_BREAKING_EPOCH: i64 = 202612170083;
pub const CHRONICLE_ACCESS_POLICY_BREAKING_EPOCH: i64 = 202612210084;
pub const OBSERVATION_ROUNDS_BREAKING_EPOCH: i64 = 202612210085;
pub const MONITORING_BREAKING_EPOCH: i64 = 202612210086;
pub const WORKSPACE_ROLE_BREAKING_EPOCH: i64 = 202612210087;
pub const REQUIRED_RUNTIME_SCHEMA_EPOCH: i64 = WORKSPACE_ROLE_BREAKING_EPOCH;

pub(crate) use realtime_notifications::require_realtime_layout;

/// This once-per-process startup gate is separate from cheap health probes.
pub async fn require_runtime_schema(pool: &PgPool) -> anyhow::Result<()> {
    match tokio::time::timeout(
        std::time::Duration::from_secs(8),
        read_committed_schema(pool, true),
    )
    .await
    {
        Ok(Ok(epoch)) if epoch == REQUIRED_RUNTIME_SCHEMA_EPOCH => Ok(()),
        _ => anyhow::bail!("Database schema does not meet this runtime's required schema."),
    }
}

/// Only explicitly reviewed breaking migrations advance this epoch. A missing,
/// failed or incoherent migration record must not permit an unsafe rollback.
pub async fn committed_breaking_epoch(pool: &PgPool) -> anyhow::Result<i64> {
    read_committed_schema(pool, false).await
}

async fn read_committed_schema(pool: &PgPool, require_current: bool) -> anyhow::Result<i64> {
    // SQLx uses a session advisory lock. Close the dedicated connection on every
    // path, including cancellation, so no lock can escape back into the pool.
    let mut connection = pool.acquire().await?;
    connection.close_on_drop();
    let mut tx = connection.begin().await?;
    // Never retain a snapshot from SQLx's pre-wait current_database() query.
    sqlx::query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED READ ONLY")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL statement_timeout='3000ms'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL lock_timeout='1000ms'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL idle_in_transaction_session_timeout='5000ms'")
        .execute(&mut *tx)
        .await?;
    Migrate::lock(&mut *tx).await?;
    let epoch = committed_breaking_epoch_in_transaction(&mut tx).await?;
    if require_current && epoch == REQUIRED_RUNTIME_SCHEMA_EPOCH {
        require_current_workflow_migrations(&mut tx).await?;
        laboratory_panel_membership::require_layout(&mut tx).await?;
        laboratory_catalog_configuration::require_layout(&mut tx).await?;
        require_laboratory_order_notes_layout(&mut tx).await?;
    }
    Migrate::unlock(&mut *tx).await?;
    tx.commit().await?;
    Ok(epoch)
}

async fn require_laboratory_order_notes_layout(
    tx: &mut Transaction<'_, Postgres>,
) -> anyhow::Result<()> {
    let ready: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS (
            SELECT 1 FROM pg_attribute
            WHERE attrelid=to_regclass('public.lab_orders') AND attname='clinical_notes'
              AND atttypid='text'::regtype AND NOT attnotnull AND NOT atthasdef AND NOT attisdropped
        ) AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid=to_regclass('public.lab_orders')
              AND conname='laboratory_order_clinical_notes_size'
              AND contype='c' AND convalidated
        )
        "#,
    )
    .fetch_one(&mut **tx)
    .await?;
    anyhow::ensure!(
        ready,
        "Database schema compatibility could not be confirmed."
    );
    Ok(())
}

/// Read the existing known history/layout policy on the caller's transaction.
/// Caller owns SQLx migration lock and bounded READ ONLY transaction. Never
/// acquire another connection, unlock ownership or require the newest epoch here.
pub(crate) async fn committed_breaking_epoch_in_transaction(
    tx: &mut Transaction<'_, Postgres>,
) -> anyhow::Result<i64> {
    let (history, layout): (bool, bool) = sqlx::query_as("SELECT to_regclass('public._sqlx_migrations') IS NOT NULL,to_regclass('public.medication_course_stops') IS NOT NULL")
        .fetch_one(&mut **tx).await?;
    let applied: Option<(bool, Vec<u8>)> = if history {
        sqlx::query_as("SELECT success,checksum FROM public._sqlx_migrations WHERE version=$1")
            .bind(TREATMENT_WINDOWS_BREAKING_EPOCH)
            .fetch_optional(&mut **tx)
            .await?
    } else {
        None
    };
    let treatment_epoch = match (applied, layout) {
        (Some((true, checksum)), true)
            if committed_checksum(TREATMENT_WINDOWS_BREAKING_EPOCH, &checksum) =>
        {
            TREATMENT_WINDOWS_BREAKING_EPOCH
        }
        (None, false) => 0,
        _ => anyhow::bail!("Database schema compatibility could not be confirmed."),
    };
    let (any_referral_layout, complete_referral_layout): (bool, bool) = sqlx::query_as(
        r#"
        WITH layout AS (
          SELECT to_regclass('public.referral_response_revisions') AS revisions,
                 to_regclass('public.referral_response_commands') AS commands,
                 to_regclass('public.referrals') AS root
        ), checks AS (
          SELECT revisions IS NOT NULL AS revision_table,
                 commands IS NOT NULL AS command_table,
                 EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=root
                   AND attname='response_version' AND NOT attisdropped) AS root_column,
                 EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=root
                   AND attname='response_version' AND atttypid='int8'::regtype
                   AND attnotnull AND NOT attisdropped) AS typed_root_column,
                 NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
                   'id','facility_id','referral_id','patient_id','version','operation','status',
                   'to_service','priority','specialist_notes','recommendations','amendment_reason',
                   'completed_at','recorded_by_user_id','recorded_by_display_name',
                   'recorded_at','imported_legacy']) required(name)
                   WHERE NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=revisions
                     AND attname=required.name AND NOT attisdropped)) AS revision_columns,
                 NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
                   'facility_id','request_key_hash','patient_id','referral_id','actor_user_id',
                   'operation','payload_digest','result_id','receipt','recorded_at']) required(name)
                   WHERE NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=commands
                     AND attname=required.name AND NOT attisdropped)) AS command_columns,
                 EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=revisions
                   AND tgname='referral_response_revision_immutable' AND tgenabled IN ('O','A')) AS revision_immutable,
                 EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=revisions
                   AND tgname='referral_response_revision_scope' AND tgenabled IN ('O','A')) AS revision_scope,
                 EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=commands
                   AND tgname='referral_response_command_immutable' AND tgenabled IN ('O','A')) AS command_immutable,
                 EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=commands
                   AND tgname='referral_response_command_complete' AND tgenabled IN ('O','A')
                   AND tgdeferrable AND tginitdeferred) AS command_complete,
                 EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=root
                   AND tgname='referral_response_root_identity_immutable' AND tgenabled IN ('O','A')) AS root_identity,
                 EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=root
                   AND tgname='referral_response_import_observation' AND tgenabled IN ('O','A')) AS import_observation,
                 EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=root
                   AND tgname='referral_response_root_consistent' AND tgenabled IN ('O','A')
                   AND tgdeferrable AND tginitdeferred) AS root_consistent
          FROM layout
        )
        SELECT revision_table OR command_table OR root_column OR root_identity,
               revision_table AND command_table AND typed_root_column AND revision_columns
               AND command_columns AND revision_immutable AND revision_scope
               AND command_immutable AND command_complete AND root_identity
               AND import_observation AND root_consistent
        FROM checks
        "#,
    )
    .fetch_one(&mut **tx)
    .await?;
    let referral_migration: Option<(bool, Vec<u8>)> = if history {
        sqlx::query_as("SELECT success,checksum FROM public._sqlx_migrations WHERE version=$1")
            .bind(REFERRAL_RESPONSES_BREAKING_EPOCH)
            .fetch_optional(&mut **tx)
            .await?
    } else {
        None
    };
    let epoch = match (
        referral_migration,
        any_referral_layout,
        complete_referral_layout,
    ) {
        (None, false, false) => treatment_epoch,
        (Some((true, checksum)), true, true)
            if treatment_epoch == TREATMENT_WINDOWS_BREAKING_EPOCH
                && committed_checksum(REFERRAL_RESPONSES_BREAKING_EPOCH, &checksum) =>
        {
            REFERRAL_RESPONSES_BREAKING_EPOCH
        }
        _ => anyhow::bail!("Database schema compatibility could not be confirmed."),
    };
    let epoch = ward_moves::committed_epoch(tx, history, epoch).await?;
    let epoch = referral_consultations::committed_epoch(tx, history, epoch).await?;
    let epoch = organization_units::committed_epoch(tx, history, epoch).await?;
    let epoch = storage_locations::committed_epoch(tx, history, epoch).await?;
    let epoch = appointment_types::committed_epoch(tx, history, epoch).await?;
    let epoch = inventory_items::committed_epoch(tx, history, epoch).await?;
    let epoch = inventory_categories::committed_epoch(tx, history, epoch).await?;
    let epoch = inventory_suppliers::committed_epoch(tx, history, epoch).await?;
    let epoch = laboratory_catalog::committed_epoch(tx, history, epoch).await?;
    let epoch = laboratory_ordered_definition::committed_epoch(tx, history, epoch).await?;
    let epoch = laboratory_test_definitions::committed_epoch(tx, history, epoch).await?;
    let epoch = stock_transfer_custody::committed_epoch(tx, history, epoch).await?;
    let epoch = clinical_note_template_governance::committed_epoch(tx, history, epoch).await?;
    let epoch = controlled_stock_reconciliation::committed_epoch(tx, history, epoch).await?;
    let epoch = department_roster_teams::committed_epoch(tx, history, epoch).await?;
    let epoch = service_price_versions::committed_epoch(tx, history, epoch).await?;
    let epoch = stock_transfer_exceptions::committed_epoch(tx, history, epoch).await?;
    let epoch = department_roster_draft_supersession::committed_epoch(tx, history, epoch).await?;
    let epoch = cash_session_movements::committed_epoch(tx, history, epoch).await?;
    let epoch = laboratory_specimen_rejections::committed_epoch(tx, history, epoch).await?;
    let epoch = medical_discharge_summary_submissions::committed_epoch(tx, history, epoch).await?;
    committed_extended_epochs(tx, history, epoch).await
}

async fn committed_extended_epochs(
    tx: &mut Transaction<'_, Postgres>,
    history: bool,
    mut epoch: i64,
) -> anyhow::Result<i64> {
    // Earlier runtimes require an exact workflow migration history. Even
    // additive workflow layouts must advance the deployment rollback fence.
    let applied: Vec<(i64, bool, Vec<u8>)> = if history {
        sqlx::query_as(
            "SELECT version,success,checksum FROM public._sqlx_migrations WHERE version >= $1 ORDER BY version",
        )
        .bind(PUBLISHED_TEAM_ROSTER_AMENDMENTS_BREAKING_EPOCH)
        .fetch_all(&mut **tx)
        .await?
    } else {
        Vec::new()
    };
    let (contact, expiry, consent) = patient_workflow_layouts::layouts(tx).await?;
    let layouts = [
        (
            PUBLISHED_TEAM_ROSTER_AMENDMENTS_BREAKING_EPOCH,
            published_team_roster_amendments::layout(tx).await?,
        ),
        (
            ADMISSION_PRIMARY_TEAMS_BREAKING_EPOCH,
            ward_primary_teams::layout(tx).await?,
        ),
        (
            LABORATORY_CATALOG_VALUES_BREAKING_EPOCH,
            laboratory_catalog_values::layout(tx).await?,
        ),
        (
            INSURANCE_RECORD_LIFECYCLE_BREAKING_EPOCH,
            insurance_record_lifecycle::layout(tx).await?,
        ),
        (
            AUDIT_EXPORTS_BREAKING_EPOCH,
            audit_exports::layout(tx).await?,
        ),
        (
            APPOINTMENT_SERIES_SCHEDULES_BREAKING_EPOCH,
            appointment_series_schedules::layout(tx).await?,
        ),
        (
            LABORATORY_ORDER_PANEL_PROVENANCE_BREAKING_EPOCH,
            laboratory_order_panel_provenance::layout(tx).await?,
        ),
        (
            INVENTORY_PARTIAL_PURCHASE_DELIVERIES_BREAKING_EPOCH,
            inventory_partial_purchase_deliveries::layout(tx).await?,
        ),
        (
            BILLING_CATALOG_METADATA_BREAKING_EPOCH,
            billing_catalog_metadata::layout(tx).await?,
        ),
        (PATIENT_CONTACT_DETAILS_BREAKING_EPOCH, contact),
        (AUDIT_EXPORT_EXPIRY_CLEANUP_BREAKING_EPOCH, expiry),
        (PATIENT_CONSENT_COMMANDS_BREAKING_EPOCH, consent),
        (
            CONFIGURED_CHART_DISCONTINUATION_REASON_BREAKING_EPOCH,
            configured_chart_discontinuation_reason::layout(tx).await?,
        ),
        (
            PAYMENT_COMMAND_IDENTITY_BREAKING_EPOCH,
            payment_command_identity::layout(tx).await?,
        ),
        (
            DISCHARGE_CANCELLATION_EVIDENCE_BREAKING_EPOCH,
            discharge_cancellation_evidence::layout(tx).await?,
        ),
        (
            REFERRAL_DESTINATIONS_BREAKING_EPOCH,
            referral_destinations::layout(tx).await?,
        ),
        (
            DISCHARGE_BILLING_REVIEW_BREAKING_EPOCH,
            sqlx::query_as::<_, (bool, bool)>(
                "SELECT count(*) > 0, count(*) FILTER (WHERE atttypid = 'text'::regtype
                    AND NOT attnotnull AND NOT atthasdef AND attgenerated = '') = 1
                 FROM pg_attribute WHERE attrelid = to_regclass('public.discharge_blocker_overrides')
                 AND attname = 'billing_revision' AND NOT attisdropped",
            )
            .fetch_one(&mut **tx)
            .await?,
        ),
        (
            REALTIME_NOTIFICATIONS_BREAKING_EPOCH,
            realtime_notifications::layout(tx).await?,
        ),
        (
            PASSWORD_WITNESS_BREAKING_EPOCH,
            sqlx::query_as::<_, (bool, bool)>(
                "SELECT count(*) > 0, count(*) FILTER (WHERE atttypid = 'timestamptz'::regtype
                    AND attnotnull AND NOT atthasdef AND attgenerated = '') = 1
                 FROM pg_attribute WHERE attrelid = to_regclass('public.controlled_stock_reconciliation_receipts')
                 AND attname = 'witness_verified_at' AND NOT attisdropped",
            )
            .fetch_one(&mut **tx)
            .await?,
        ),
        (
            SERVICE_WRITE_GUARDS_BREAKING_EPOCH,
            service_write_guards::layout(tx).await?,
        ),
        (
            STAFF_SERVICE_ASSIGNMENTS_BREAKING_EPOCH,
            staff_service_assignments::layout(tx).await?,
        ),
        (
            CHRONICLE_ACCESS_POLICY_BREAKING_EPOCH,
            chronicle_access_policy::layout(tx).await?,
        ),
        (
            OBSERVATION_ROUNDS_BREAKING_EPOCH,
            sqlx::query_as::<_, (bool, bool)>(
                "WITH col AS (
                     SELECT a.atttypid = 'uuid'::regtype AND NOT a.attnotnull
                         AND pg_get_expr(d.adbin,d.adrelid) = 'gen_random_uuid()' AS ready
                     FROM pg_attribute a
                     LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
                     WHERE a.attrelid=to_regclass('public.chart_entries')
                         AND a.attname='observation_round_id' AND NOT a.attisdropped
                 ), idx AS (
                     SELECT i.indisvalid AND i.indisunique AND i.indnkeyatts=2
                         AND pg_get_indexdef(i.indexrelid,1,true)='observation_round_id'
                         AND pg_get_indexdef(i.indexrelid,2,true)='entry_type'
                         AND pg_get_expr(i.indpred,i.indrelid)='(observation_round_id IS NOT NULL)' AS ready
                     FROM pg_index i WHERE i.indrelid=to_regclass('public.chart_entries')
                         AND i.indexrelid=to_regclass('public.chart_entries_round_type_unique')
                 )
                 SELECT EXISTS(SELECT FROM col) OR EXISTS(SELECT FROM idx),
                        EXISTS(SELECT FROM col WHERE ready) AND EXISTS(SELECT FROM idx WHERE ready)",
            ).fetch_one(&mut **tx).await?,
        ),
        (
            MONITORING_BREAKING_EPOCH,
            sqlx::query_as::<_, (bool, bool)>(
                "WITH cols AS (
                   SELECT attrelid, attname, atttypid FROM pg_attribute
                   WHERE attrelid IN (to_regclass('public.configured_chart_assignments'),
                                      to_regclass('public.configured_chart_assignment_changes'))
                     AND attname IN ('interval_minutes','initial_interval_minutes','result_interval_minutes')
                     AND NOT attisdropped
                 ), idx AS (
                   SELECT indisvalid AND indisunique AND indnkeyatts=5
                       AND pg_get_indexdef(indexrelid,1,true)='facility_id'
                       AND pg_get_indexdef(indexrelid,2,true)='patient_id'
                       AND pg_get_indexdef(indexrelid,3,true)='template_id'
                       AND pg_get_indexdef(indexrelid,4,true)='scope'
                       AND pg_get_indexdef(indexrelid,5,true)='COALESCE(admission_id, encounter_id, patient_id)'
                       AND pg_get_expr(indpred,indrelid) LIKE '%initial_interval_minutes IS NOT NULL%'
                       AND pg_get_expr(indpred,indrelid) LIKE '%''active''%''paused''%' AS ready
                   FROM pg_index WHERE indexrelid=to_regclass('public.monitoring_active_once')
                       AND indrelid=to_regclass('public.configured_chart_assignments')
                 ), provenance AS (
                   SELECT count(*)=2 AS ready FROM pg_attribute
                   WHERE attrelid=to_regclass('public.configured_chart_template_versions')
                       AND attname IN ('published_by','client_request_id') AND NOT attnotnull AND NOT attisdropped
                 )
                 SELECT EXISTS(SELECT FROM cols) OR EXISTS(SELECT FROM idx) OR (SELECT ready FROM provenance),
                        (SELECT count(*) FROM cols WHERE atttypid='int4'::regtype AND
                            (attname='interval_minutes'
                             OR (attname='initial_interval_minutes' AND attrelid=to_regclass('public.configured_chart_assignments'))
                             OR (attname='result_interval_minutes' AND attrelid=to_regclass('public.configured_chart_assignment_changes'))))=4
                        AND (SELECT ready FROM provenance) AND EXISTS(SELECT FROM idx WHERE ready)",
            ).fetch_one(&mut **tx).await?,
        ),
        (
            WORKSPACE_ROLE_BREAKING_EPOCH,
            sqlx::query_as::<_, (bool, bool)>(
                "WITH col AS (
                     SELECT attnum, atttypid='text'::regtype AND NOT attnotnull AND NOT atthasdef AS ready
                     FROM pg_attribute WHERE attrelid=to_regclass('public.staff_profiles')
                       AND attname='workspace_role' AND NOT attisdropped
                 ), rule AS (
                     SELECT convalidated AND contype='c' AND conkey=ARRAY[(SELECT attnum FROM col)] AS ready
                     FROM pg_constraint WHERE conrelid=to_regclass('public.staff_profiles')
                       AND conname='staff_profiles_workspace_role_check'
                 )
                 SELECT EXISTS(SELECT FROM col) OR EXISTS(SELECT FROM rule),
                        EXISTS(SELECT FROM col WHERE ready) AND EXISTS(SELECT FROM rule WHERE ready)",
            ).fetch_one(&mut **tx).await?,
        ),
    ];
    let mut applied = applied.iter().peekable();
    let mut predecessor = MEDICAL_DISCHARGE_SUMMARY_SUBMISSIONS_BREAKING_EPOCH;
    for (version, (present, complete)) in layouts {
        let row = applied.next_if(|(applied_version, _, _)| *applied_version == version);
        match (row, present, complete) {
            (None, false, false) => {}
            (Some((_, true, checksum)), true, true)
                if epoch == predecessor && committed_checksum(version, checksum) =>
            {
                epoch = version;
            }
            _ => anyhow::bail!("Database schema compatibility could not be confirmed."),
        }
        predecessor = version;
    }
    anyhow::ensure!(
        applied.next().is_none(),
        "Database schema compatibility could not be confirmed."
    );
    Ok(epoch)
}

async fn require_current_workflow_migrations(
    tx: &mut Transaction<'_, Postgres>,
) -> anyhow::Result<()> {
    let migrations: Vec<(i64, bool, Vec<u8>)> = sqlx::query_as(
        "SELECT version, success, checksum FROM public._sqlx_migrations WHERE version >= $1 ORDER BY version",
    )
    .bind(STOCK_TRANSFER_CUSTODY_BREAKING_EPOCH)
    .fetch_all(&mut **tx)
    .await?;
    let expected = crate::migrate::MIGRATOR
        .iter()
        .filter(|migration| migration.version >= STOCK_TRANSFER_CUSTODY_BREAKING_EPOCH)
        .filter(|migration| !migration.migration_type.is_down_migration());
    if !expected
        .map(|migration| (migration.version, true, migration.checksum.as_ref()))
        .eq(migrations
            .iter()
            .map(|(version, success, checksum)| (*version, *success, checksum.as_slice())))
    {
        anyhow::bail!("Database schema compatibility could not be confirmed.");
    }
    Ok(())
}

fn committed_checksum(version: i64, actual: &[u8]) -> bool {
    crate::migrate::MIGRATOR
        .iter()
        .find(|migration| migration.version == version)
        .is_some_and(|migration| migration.checksum.as_ref() == actual)
}
