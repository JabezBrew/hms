use chrono::{DateTime, Utc};
use hms_domain::ward::{
    AdmissionStatus, BedStatus, DischargeBlocker, DischargeBlockerKind, DischargeBlockerStatus,
    DischargeCancellationDetail, DischargeCancellationEvidence, DischargeCaseDetail,
    DischargeCaseListItem, DischargeInvoiceSummary, DischargeNursingRelease,
    DischargeNursingReleaseStatus, DischargeStatus, DischargeWorkflowAction,
};
use hms_observability::observe_db_query;
use sha2::{Digest, Sha256};
use sqlx::{FromRow, Postgres, QueryBuilder};
use uuid::Uuid;

use crate::billing::admission_balances::{BILLING_REVISION, DISCHARGE_INVOICES};
use crate::codec;
use crate::PgPool;

use super::nursing_access::{self, NursingActor, NursingError};
use super::{AdmissionContext, WardCursor};

#[derive(Clone, Debug, FromRow)]
struct DischargeCaseRow {
    id: Uuid,
    admission_case_id: Uuid,
    patient_id: Uuid,
    encounter_id: Option<Uuid>,
    visit_id: Option<Uuid>,
    patient_code: String,
    patient_display_name: String,
    ward_id: Uuid,
    ward_name: String,
    status: String,
    requested_at: DateTime<Utc>,
    discharged_at: Option<DateTime<Utc>>,
    nursing_release_education: Option<String>,
    nursing_release_instructions: Option<String>,
    nursing_released_at: Option<DateTime<Utc>>,
    pharmacy_required: bool,
    discharge_summary_posted_at: Option<DateTime<Utc>>,
    pharmacy_dispensed_at: Option<DateTime<Utc>>,
    invoice_count: i64,
    patient_balance_due_minor: Option<i64>,
    finance_pending: bool,
    invoice_currency: Option<String>,
    discharge_summary_hold_reason: Option<String>,
    nursing_release_hold_reason: Option<String>,
    pharmacy_clearance_hold_reason: Option<String>,
    billing_clearance_hold_reason: Option<String>,
    discharge_summary_override_reason: Option<String>,
    nursing_release_override_reason: Option<String>,
    pharmacy_clearance_override_reason: Option<String>,
    billing_clearance_override_reason: Option<String>,
}

#[derive(Clone, Debug, FromRow)]
struct DischargeContextRow {
    admission_case_id: Uuid,
}

#[derive(Clone, Debug, FromRow)]
struct DischargeCompletionContextRow {
    admission_case_id: Uuid,
    bed_id: Option<Uuid>,
}

#[derive(Debug)]
pub struct DischargeAdmissionNotPending;

impl std::fmt::Display for DischargeAdmissionNotPending {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the admission is not pending discharge")
    }
}

impl std::error::Error for DischargeAdmissionNotPending {}

pub async fn list_discharge_cases(
    pool: &PgPool,
    facility_id: Uuid,
    admission_case_id: Option<Uuid>,
    cursor: Option<WardCursor>,
    limit: i64,
) -> anyhow::Result<Vec<DischargeCaseListItem>> {
    let mut query = discharge_query();
    query.push(" WHERE discharge_cases.facility_id = ");
    query.push_bind(facility_id);
    if let Some(admission_case_id) = admission_case_id {
        query.push(" AND discharge_cases.admission_case_id = ");
        query.push_bind(admission_case_id);
    }
    if let Some(cursor) = cursor {
        query.push(" AND (discharge_cases.requested_at, discharge_cases.id) > (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }
    query.push(" ORDER BY discharge_cases.requested_at ASC, discharge_cases.id ASC LIMIT ");
    query.push_bind(limit);

    let rows = observe_db_query(
        "ward.discharge_cases.list",
        query.build_query_as::<DischargeCaseRow>().fetch_all(pool),
    )
    .await?;
    rows.into_iter().map(discharge_from_row).collect()
}

pub async fn get_discharge_case(
    pool: &PgPool,
    facility_id: Uuid,
    discharge_case_id: Uuid,
) -> anyhow::Result<Option<DischargeCaseListItem>> {
    let mut query = discharge_query();
    query.push(" WHERE discharge_cases.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND discharge_cases.id = ");
    query.push_bind(discharge_case_id);
    let row = observe_db_query(
        "ward.discharge_cases.get",
        query
            .build_query_as::<DischargeCaseRow>()
            .fetch_optional(pool),
    )
    .await?;
    row.map(discharge_from_row).transpose()
}

#[derive(FromRow)]
struct DischargeCaseDetailRow {
    #[sqlx(flatten)]
    case: DischargeCaseRow,
    cancellation_revision: i64,
}

pub async fn get_discharge_case_detail(
    pool: &PgPool,
    facility_id: Uuid,
    discharge_case_id: Uuid,
) -> anyhow::Result<Option<DischargeCaseDetail>> {
    let mut query = QueryBuilder::<Postgres>::new(
        "SELECT detail.*, COALESCE((SELECT revision FROM discharge_cancellation_events WHERE facility_id = ",
    );
    query.push_bind(facility_id);
    query.push(" AND discharge_case_id = detail.id ORDER BY revision DESC LIMIT 1), 0) AS cancellation_revision FROM (");
    query.push(discharge_query().sql());
    query.push(" WHERE discharge_cases.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND discharge_cases.id = ");
    query.push_bind(discharge_case_id);
    query.push(") detail");
    let row = observe_db_query(
        "ward.discharge_cases.get_detail",
        query
            .build_query_as::<DischargeCaseDetailRow>()
            .fetch_optional(pool),
    )
    .await?;
    row.map(|row| {
        Ok(DischargeCaseDetail {
            case: discharge_from_row(row.case)?,
            cancellation_revision: row.cancellation_revision,
        })
    })
    .transpose()
}

pub async fn request_discharge(
    pool: &PgPool,
    id: Uuid,
    facility_id: Uuid,
    admission: &AdmissionContext,
    encounter_id: Option<Uuid>,
    visit_id: Option<Uuid>,
    actor_user_id: Uuid,
) -> anyhow::Result<DischargeCaseListItem> {
    let mut transaction = pool.begin().await?;
    // Take the discharge row before updating its admission, as completion does.
    let discharge = observe_db_query(
        "ward.discharge_cases.request.insert",
        sqlx::query(
            r#"
        INSERT INTO discharge_cases (
            id,
            facility_id,
            admission_case_id,
            patient_id,
            encounter_id,
            visit_id,
            status,
            created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        ON CONFLICT (admission_case_id) DO UPDATE
        SET status = EXCLUDED.status,
            encounter_id = COALESCE(EXCLUDED.encounter_id, discharge_cases.encounter_id),
            visit_id = COALESCE(EXCLUDED.visit_id, discharge_cases.visit_id),
            updated_at = now()
        WHERE discharge_cases.facility_id = EXCLUDED.facility_id
          AND discharge_cases.patient_id = EXCLUDED.patient_id
          AND discharge_cases.status IN ('requested', 'cancelled')
        "#,
        )
        .bind(id)
        .bind(facility_id)
        .bind(admission.id)
        .bind(admission.patient_id)
        .bind(encounter_id.or(admission.encounter_id))
        .bind(visit_id.or(admission.visit_id))
        .bind(codec::encode(DischargeStatus::Requested)?)
        .bind(actor_user_id)
        .execute(&mut *transaction),
    )
    .await?;
    if discharge.rows_affected() == 0 {
        anyhow::bail!("discharge can no longer be requested");
    }

    let admission_update = observe_db_query(
        "ward.discharge_cases.request.mark_admission_pending",
        sqlx::query(
            r#"
        UPDATE admission_cases
        SET status = $1,
            updated_at = now()
        WHERE facility_id = $2 AND id = $3 AND patient_id = $4
          AND status IN ('admitted', 'discharge_pending')
        "#,
        )
        .bind(codec::encode(AdmissionStatus::DischargePending)?)
        .bind(facility_id)
        .bind(admission.id)
        .bind(admission.patient_id)
        .execute(&mut *transaction),
    )
    .await?;
    if admission_update.rows_affected() == 0 {
        anyhow::bail!("discharge requires an active admission");
    }

    let item = discharge_item_by_admission(&mut *transaction, facility_id, admission.id).await?;
    transaction.commit().await?;
    Ok(item)
}

/// Exact case scope resolved by the service before accepting nursing narrative.
#[derive(Clone, Copy, FromRow)]
pub struct NursingReleaseTarget {
    pub discharge_id: Uuid,
    pub admission_id: Uuid,
    pub patient_id: Uuid,
    pub ward_id: Uuid,
}

#[derive(Debug)]
pub struct NursingReleaseAlreadyRecorded;

impl std::fmt::Display for NursingReleaseAlreadyRecorded {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("nursing release already recorded")
    }
}

impl std::error::Error for NursingReleaseAlreadyRecorded {}

#[derive(FromRow)]
struct NursingReleaseSource {
    admission_case_id: Uuid,
    patient_id: Uuid,
    status: String,
    nursing_release_education: Option<String>,
    nursing_release_instructions: Option<String>,
    nursing_released_at: Option<DateTime<Utc>>,
    nursing_released_by_user_id: Option<Uuid>,
}

impl NursingReleaseSource {
    fn has_evidence(&self) -> bool {
        self.nursing_released_at.is_some()
            || self.nursing_released_by_user_id.is_some()
            || self.nursing_release_education.is_some()
            || self.nursing_release_instructions.is_some()
    }
}

#[derive(FromRow)]
struct NursingReleaseReadRow {
    id: Uuid,
    #[sqlx(flatten)]
    source: NursingReleaseSource,
    has_local_author: bool,
}

#[derive(FromRow)]
struct NursingReleaseAdmission {
    ward_id: Uuid,
    status: String,
    ward_active: bool,
}

impl NursingReleaseAdmission {
    fn allows_release(&self) -> bool {
        self.status == "discharge_pending" && self.ward_active
    }
}

pub async fn nursing_release_target(
    pool: &PgPool,
    facility_id: Uuid,
    discharge_id: Uuid,
) -> anyhow::Result<Option<NursingReleaseTarget>> {
    Ok(observe_db_query(
        "ward.discharge_cases.nursing_release.target",
        sqlx::query_as(
            r#"
            SELECT d.id AS discharge_id, d.admission_case_id AS admission_id,
                   d.patient_id, a.ward_id
            FROM discharge_cases d
            JOIN admission_cases a ON a.facility_id = d.facility_id
                 AND a.id = d.admission_case_id AND a.patient_id = d.patient_id
            WHERE d.facility_id = $1 AND d.id = $2
            "#,
        )
        .bind(facility_id)
        .bind(discharge_id)
        .fetch_optional(pool),
    )
    .await?)
}

pub async fn read_admission_nursing_release(
    pool: &PgPool,
    mut actor: NursingActor,
    admission_id: Uuid,
    patient_id: Uuid,
    expected_ward_id: Uuid,
) -> anyhow::Result<Option<DischargeNursingRelease>> {
    let facility_id = actor.facility_id;
    let mut tx = pool.begin().await?;
    // Lock in the same order as the release write and discharge completion.
    let source = observe_db_query(
        "ward.discharge_cases.nursing_release.read",
        sqlx::query_as::<_, NursingReleaseReadRow>(
            r#"
            SELECT d.id, d.admission_case_id, d.patient_id, d.status, d.nursing_release_education,
                   d.nursing_release_instructions, d.nursing_released_at, d.nursing_released_by_user_id,
                   EXISTS (SELECT 1 FROM users u WHERE u.id = d.nursing_released_by_user_id
                                                  AND u.facility_id = d.facility_id) AS has_local_author
            FROM discharge_cases d
            WHERE d.facility_id = $1 AND d.admission_case_id = $2
            FOR SHARE OF d
            "#,
        )
        .bind(facility_id)
        .bind(admission_id)
        .fetch_optional(&mut *tx),
    )
    .await?;
    let admission =
        lock_nursing_release_admission(&mut tx, facility_id, admission_id, patient_id).await?;
    let wards = nursing_access::verify(&mut tx, &mut actor).await?;
    nursing_access::ward(&wards, admission.ward_id)?;
    if admission.ward_id != expected_ward_id {
        return Err(NursingError::InvalidContext.into());
    }

    let result = if let Some(NursingReleaseReadRow {
        id,
        source,
        has_local_author,
    }) = source
    {
        if source.patient_id != patient_id {
            return Err(NursingError::InvalidContext.into());
        }
        let discharge_status = codec::decode(&source.status)?;
        let has_text = |text: Option<&str>| text.is_some_and(|text| !text.trim().is_empty());
        let release_status = if source.nursing_released_at.is_some()
            && has_local_author
            && has_text(source.nursing_release_education.as_deref())
            && has_text(source.nursing_release_instructions.as_deref())
        {
            DischargeNursingReleaseStatus::Recorded
        } else if source.has_evidence() {
            DischargeNursingReleaseStatus::Incomplete
        } else {
            DischargeNursingReleaseStatus::NotRecorded
        };
        Some(DischargeNursingRelease {
            discharge_case_id: id,
            admission_case_id: admission_id,
            patient_id,
            ward_id: admission.ward_id,
            discharge_status,
            release_status,
            can_record: release_status == DischargeNursingReleaseStatus::NotRecorded
                && discharge_status == DischargeStatus::Requested
                && admission.allows_release(),
            recorded_at: source.nursing_released_at,
            recorded_by_current_user: source.nursing_released_by_user_id == Some(actor.user_id)
                && release_status == DischargeNursingReleaseStatus::Recorded,
            education: source.nursing_release_education,
            instructions: source.nursing_release_instructions,
        })
    } else {
        None
    };
    nursing_access::deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}

async fn lock_nursing_release_admission(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    admission_id: Uuid,
    patient_id: Uuid,
) -> anyhow::Result<NursingReleaseAdmission> {
    observe_db_query(
        "ward.discharge_cases.nursing_release.admission",
        sqlx::query_as(
            r#"
            SELECT a.ward_id, a.status, w.status = 'active' AS ward_active
            FROM admission_cases a
            JOIN patients p ON p.id = a.patient_id AND p.facility_id = a.facility_id
            JOIN wards w ON w.id = a.ward_id AND w.facility_id = a.facility_id
            WHERE a.facility_id = $1 AND a.id = $2 AND a.patient_id = $3
            FOR SHARE OF a, p, w
            "#,
        )
        .bind(facility_id)
        .bind(admission_id)
        .bind(patient_id)
        .fetch_optional(&mut **tx),
    )
    .await?
    .ok_or_else(|| NursingError::InvalidContext.into())
}

/// Trusted repository entry point. HTTP writes must retain the nursing actor proof.
pub async fn record_nursing_release(
    pool: &PgPool,
    facility_id: Uuid,
    discharge_case_id: Uuid,
    education: String,
    instructions: String,
    actor_user_id: Uuid,
) -> anyhow::Result<Option<DischargeCaseListItem>> {
    record_nursing_release_inner(
        pool,
        facility_id,
        discharge_case_id,
        education,
        instructions,
        actor_user_id,
        None,
    )
    .await
}

pub async fn record_nursing_release_authorized(
    pool: &PgPool,
    actor: NursingActor,
    target: NursingReleaseTarget,
    education: String,
    instructions: String,
) -> anyhow::Result<Option<DischargeCaseListItem>> {
    record_nursing_release_inner(
        pool,
        actor.facility_id,
        target.discharge_id,
        education,
        instructions,
        actor.user_id,
        Some((actor, target)),
    )
    .await
}

async fn record_nursing_release_inner(
    pool: &PgPool,
    facility_id: Uuid,
    discharge_case_id: Uuid,
    education: String,
    instructions: String,
    actor_user_id: Uuid,
    mut authorization: Option<(NursingActor, NursingReleaseTarget)>,
) -> anyhow::Result<Option<DischargeCaseListItem>> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
        .execute(&mut *tx)
        .await?;
    // Follow discharge -> admission ordering used by request, cancel and completion.
    let source = observe_db_query(
        "ward.discharge_cases.nursing_release.source",
        sqlx::query_as::<_, NursingReleaseSource>(
            r#"
            SELECT admission_case_id, patient_id, status, nursing_release_education,
                   nursing_release_instructions, nursing_released_at, nursing_released_by_user_id
            FROM discharge_cases
            WHERE facility_id = $1 AND id = $2
            FOR UPDATE
            "#,
        )
        .bind(facility_id)
        .bind(discharge_case_id)
        .fetch_optional(&mut *tx),
    )
    .await?;
    let Some(source) = source else {
        return Ok(None);
    };
    let admission = lock_nursing_release_admission(
        &mut tx,
        facility_id,
        source.admission_case_id,
        source.patient_id,
    )
    .await?;
    if let Some((actor, target)) = authorization.as_mut() {
        let wards = nursing_access::verify(&mut tx, actor).await?;
        nursing_access::ward(&wards, admission.ward_id)?;
        if source.patient_id != target.patient_id
            || source.admission_case_id != target.admission_id
            || admission.ward_id != target.ward_id
        {
            return Err(NursingError::InvalidContext.into());
        }
    }
    if source.status != codec::encode(DischargeStatus::Requested)? || !admission.allows_release() {
        return Ok(None);
    }

    if source.has_evidence() {
        // Existing or partially imported evidence is immutable. A retry is only
        // a read when the complete original record matches this actor and text.
        if source.nursing_released_at.is_none()
            || source.nursing_released_by_user_id != Some(actor_user_id)
            || source.nursing_release_education.as_deref() != Some(education.as_str())
            || source.nursing_release_instructions.as_deref() != Some(instructions.as_str())
        {
            return Err(NursingReleaseAlreadyRecorded.into());
        }
    } else {
        observe_db_query(
            "ward.discharge_cases.nursing_release.record",
            sqlx::query(
                r#"
                UPDATE discharge_cases
                SET nursing_release_education = $1,
                    nursing_release_instructions = $2,
                    nursing_released_at = statement_timestamp(),
                    nursing_released_by_user_id = $3,
                    updated_at = statement_timestamp()
                WHERE facility_id = $4 AND id = $5
                "#,
            )
            .bind(education)
            .bind(instructions)
            .bind(actor_user_id)
            .bind(facility_id)
            .bind(discharge_case_id)
            .execute(&mut *tx),
        )
        .await?;
        if let Some((actor, _)) = authorization.as_ref() {
            nursing_access::audit(
                &mut tx,
                actor,
                discharge_case_id,
                "nursing.discharge_release.recorded",
                "discharge_case",
            )
            .await?;
        }
    }
    let result =
        discharge_item_by_admission(&mut *tx, facility_id, source.admission_case_id).await?;
    if let Some((actor, _)) = authorization.as_ref() {
        nursing_access::deadline(&mut tx, actor).await?;
    }
    tx.commit().await?;
    Ok(Some(result))
}

pub async fn hold_discharge_blocker(
    pool: &PgPool,
    facility_id: Uuid,
    discharge_case_id: Uuid,
    blocker_type: DischargeBlockerKind,
    reason: String,
    actor_user_id: Uuid,
) -> anyhow::Result<Option<DischargeCaseListItem>> {
    let blocker_type = codec::encode(blocker_type)?;
    let row = observe_db_query(
        "ward.discharge_cases.blocker_hold",
        sqlx::query_as::<_, DischargeContextRow>(
            r#"
        WITH target AS (
            SELECT admission_case_id
            FROM discharge_cases
            WHERE facility_id = $1
              AND id = $2
              AND status = $3
            FOR UPDATE
        ),
        upserted AS (
            INSERT INTO discharge_blocker_holds (
                id, facility_id, discharge_case_id, blocker_type, reason, held_by_user_id, released_at
            )
            SELECT $4, $1, $2, $5, $6, $7, NULL
            FROM target
            ON CONFLICT (discharge_case_id, blocker_type) DO UPDATE
            SET reason = EXCLUDED.reason,
                held_by_user_id = EXCLUDED.held_by_user_id,
                held_at = now(),
                released_at = NULL
            RETURNING discharge_case_id
        )
        SELECT target.admission_case_id
        FROM target
        JOIN upserted ON TRUE
        "#,
        )
        .bind(facility_id)
        .bind(discharge_case_id)
        .bind(codec::encode(DischargeStatus::Requested)?)
        .bind(Uuid::new_v4())
        .bind(blocker_type)
        .bind(reason)
        .bind(actor_user_id)
        .fetch_optional(pool),
    )
    .await?;

    match row {
        Some(row) => Ok(Some(
            discharge_item_by_admission(pool, facility_id, row.admission_case_id).await?,
        )),
        None => Ok(None),
    }
}

pub async fn override_discharge_blocker(
    pool: &PgPool,
    facility_id: Uuid,
    discharge_case_id: Uuid,
    blocker_type: DischargeBlockerKind,
    reason: String,
    actor_user_id: Uuid,
    reauth_verified_at: DateTime<Utc>,
) -> anyhow::Result<Option<DischargeCaseListItem>> {
    override_discharge_blocker_inner(
        pool,
        facility_id,
        discharge_case_id,
        blocker_type,
        reason,
        actor_user_id,
        reauth_verified_at,
        None,
        None,
    )
    .await
}

pub async fn override_discharge_blocker_authorized(
    pool: &PgPool,
    facility_id: Uuid,
    discharge_case_id: Uuid,
    blocker_type: DischargeBlockerKind,
    reason: String,
    actor_user_id: Uuid,
    reauth_verified_at: DateTime<Utc>,
    expected_billing_revision: Option<String>,
    authorization: crate::auth::assurance::BusinessFactorActor,
) -> anyhow::Result<Option<DischargeCaseListItem>> {
    override_discharge_blocker_inner(
        pool,
        facility_id,
        discharge_case_id,
        blocker_type,
        reason,
        actor_user_id,
        reauth_verified_at,
        expected_billing_revision,
        Some(authorization),
    )
    .await
}

async fn override_discharge_blocker_inner(
    pool: &PgPool,
    facility_id: Uuid,
    discharge_case_id: Uuid,
    blocker_type: DischargeBlockerKind,
    reason: String,
    actor_user_id: Uuid,
    reauth_verified_at: DateTime<Utc>,
    expected_billing_revision: Option<String>,
    authorization: Option<crate::auth::assurance::BusinessFactorActor>,
) -> anyhow::Result<Option<DischargeCaseListItem>> {
    let mut transaction = pool.begin().await?;
    // Match canonical complete_discharge: case parent precedes current actor
    // proof. An actor-first override would invert the existing closure order.
    // Clinical completion freezes the care record. Only the separate
    // finance follow-up may still receive an audited exception.
    let status: Option<String> = sqlx::query_scalar(
        "SELECT status FROM discharge_cases WHERE facility_id=$1 AND id=$2
         AND (status='requested' OR (status='completed' AND $3)) FOR UPDATE",
    )
    .bind(facility_id)
    .bind(discharge_case_id)
    .bind(blocker_type == DischargeBlockerKind::BillingClearance)
    .fetch_optional(&mut *transaction)
    .await?;
    let Some(status) = status else {
        return Ok(None);
    };
    let privileged_deadline = if let Some(mut actor) = authorization {
        if blocker_type == DischargeBlockerKind::BillingClearance {
            if expected_billing_revision.is_none() {
                return Ok(None);
            }
            crate::auth::assurance::require_family_privileged_tx(
                &mut transaction,
                &mut actor.identity,
                facility_id,
                actor_user_id,
                hms_domain::deployment::PermissionCode::BillingManage,
                hms_domain::deployment::FeatureKey::Billing,
            )
            .await?;
        }
        Some(
            crate::auth::assurance::require_family_business_tx(
                &mut transaction,
                &mut actor,
                facility_id,
                actor_user_id,
                hms_domain::deployment::PermissionCode::AdmissionManage,
                hms_domain::deployment::FeatureKey::Admissions,
            )
            .await?,
        )
    } else {
        None
    };
    let blocker_type = codec::encode(blocker_type)?;
    let query = format!(
        r#"
        WITH target AS (
            SELECT discharge_cases.admission_case_id,
                   CASE WHEN $5 = 'billing_clearance' THEN (
                       SELECT {BILLING_REVISION} FROM LATERAL ({DISCHARGE_INVOICES}) evidence
                   ) END AS revision
            FROM discharge_cases
            JOIN admission_cases ON (admission_cases.facility_id, admission_cases.id, admission_cases.patient_id)
                                 = (discharge_cases.facility_id, discharge_cases.admission_case_id, discharge_cases.patient_id)
            WHERE discharge_cases.facility_id = $1
              AND discharge_cases.id = $2
              AND discharge_cases.status = $3
        ),
        upserted AS (
            INSERT INTO discharge_blocker_overrides (
                id, facility_id, discharge_case_id, blocker_type, reason,
                overridden_by_user_id, reauth_verified_at, billing_revision
            )
            SELECT $4, $1, $2, $5, $6, $7, $8, revision
            FROM target WHERE $9::text IS NULL OR revision = $9
            ON CONFLICT (discharge_case_id, blocker_type) DO UPDATE
            SET reason = EXCLUDED.reason,
                overridden_by_user_id = EXCLUDED.overridden_by_user_id,
                reauth_verified_at = EXCLUDED.reauth_verified_at,
                billing_revision = EXCLUDED.billing_revision,
                created_at = clock_timestamp()
            RETURNING discharge_case_id
        )
        SELECT target.admission_case_id
        FROM target
        JOIN upserted ON TRUE
        "#
    );
    let row = observe_db_query(
        "ward.discharge_cases.blocker_override",
        sqlx::query_as::<_, DischargeContextRow>(&query)
            .bind(facility_id)
            .bind(discharge_case_id)
            .bind(status)
            .bind(Uuid::new_v4())
            .bind(blocker_type)
            .bind(reason)
            .bind(actor_user_id)
            .bind(reauth_verified_at)
            .bind(expected_billing_revision)
            .fetch_optional(&mut *transaction),
    )
    .await?;

    let Some(row) = row else {
        return Ok(None);
    };
    sqlx::query("INSERT INTO audit_events(id,facility_id,actor_user_id,event_type,resource_type,resource_id,metadata) VALUES(gen_random_uuid(),$1,$2,'admission.discharge_blocker.overridden','discharge_case',$3,'{}'::jsonb)")
        .bind(facility_id).bind(actor_user_id).bind(discharge_case_id).execute(&mut *transaction).await?;
    let result =
        discharge_item_by_admission(&mut *transaction, facility_id, row.admission_case_id).await?;
    if let Some(end) = privileged_deadline {
        crate::auth::assurance::check_privileged_deadline_tx(&mut transaction, end).await?;
    }
    transaction.commit().await?;
    Ok(Some(result))
}

pub async fn complete_discharge(
    pool: &PgPool,
    facility_id: Uuid,
    discharge_case_id: Uuid,
) -> anyhow::Result<Option<DischargeCaseListItem>> {
    complete_discharge_inner(pool, facility_id, discharge_case_id, None, None, None).await
}
pub async fn complete_discharge_authorized(
    pool: &PgPool,
    actor: super::admission_advisories::AdmissionClosureActor,
    discharge_case_id: Uuid,
) -> anyhow::Result<Option<DischargeCaseListItem>> {
    complete_discharge_reviewed(pool, actor, discharge_case_id, None, None).await
}

pub async fn complete_discharge_reviewed(
    pool: &PgPool,
    actor: super::admission_advisories::AdmissionClosureActor,
    discharge_case_id: Uuid,
    expected_cancellation_revision: Option<i64>,
    expected_placement_revision: Option<i64>,
) -> anyhow::Result<Option<DischargeCaseListItem>> {
    complete_discharge_inner(
        pool,
        actor.facility_id,
        discharge_case_id,
        Some(actor),
        expected_cancellation_revision,
        expected_placement_revision,
    )
    .await
}
async fn complete_discharge_inner(
    pool: &PgPool,
    facility_id: Uuid,
    discharge_case_id: Uuid,
    mut actor: Option<super::admission_advisories::AdmissionClosureActor>,
    expected_cancellation_revision: Option<i64>,
    expected_placement_revision: Option<i64>,
) -> anyhow::Result<Option<DischargeCaseListItem>> {
    let mut transaction = pool.begin().await?;
    // Refresh the clearance snapshot after waiting for a financial writer,
    // even if this connection normally uses a fixed transaction snapshot.
    sqlx::query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
        .execute(&mut *transaction)
        .await?;
    // Preserve canonical discharge -> admission -> bed ordering. The locked
    // admission refreshes actual placement after waits before retiring children.
    let source: Option<(Uuid, Uuid, Option<Uuid>, Option<Uuid>)> = sqlx::query_as(
        "SELECT admission_case_id, patient_id, encounter_id, visit_id
         FROM discharge_cases
         WHERE facility_id = $1 AND id = $2 AND status = 'requested'
         FOR UPDATE",
    )
    .bind(facility_id)
    .bind(discharge_case_id)
    .fetch_optional(&mut *transaction)
    .await?;
    let Some((admission_id, patient_id, discharge_encounter, discharge_visit)) = source else {
        return Ok(None);
    };
    let admission: Option<(String, Option<Uuid>, Option<Uuid>, i64)> = sqlx::query_as(
        "SELECT status, encounter_id, visit_id, placement_revision FROM admission_cases
         WHERE facility_id = $1 AND id = $2 AND patient_id = $3
         FOR UPDATE",
    )
    .bind(facility_id)
    .bind(admission_id)
    .bind(patient_id)
    .fetch_optional(&mut *transaction)
    .await?;
    let Some((admission_status, admission_encounter, admission_visit, placement_revision)) =
        admission
    else {
        return Ok(None);
    };
    let inherited_source = discharge_encounter
        .or(admission_encounter)
        .map(|id| ("encounter", id))
        .or_else(|| discharge_visit.or(admission_visit).map(|id| ("visit", id)));
    // Take the financial fence before retaining actor authority. Reversal takes
    // its shared fence before locking the billing actor and reviewer.
    lock_discharge_billing_sources(
        &mut transaction,
        facility_id,
        patient_id,
        [Some(("admission", admission_id)), inherited_source],
        true,
    )
    .await?;
    if let Some(actor) = actor.as_mut() {
        super::admission_advisories::verify_closure(&mut transaction, actor).await?;
    }
    if let Some(expected) = expected_cancellation_revision {
        let current =
            latest_cancellation_revision(&mut transaction, facility_id, discharge_case_id).await?;
        if expected != current {
            return Err(DischargeCancellationContextChanged.into());
        }
    }
    if codec::decode::<AdmissionStatus>(&admission_status)? != AdmissionStatus::DischargePending {
        return Err(DischargeAdmissionNotPending.into());
    }
    if expected_placement_revision.is_some_and(|expected| expected != placement_revision) {
        return Err(DischargePlacementContextChanged.into());
    }

    // Read live blocker sources after waiting for the discharge, admission and
    // actor. The discharge lock serializes the release, hold and override commands.
    let current = discharge_item_by_admission(&mut *transaction, facility_id, admission_id).await?;
    if current.blockers.iter().any(|blocker| {
        blocker.blocking
            && !matches!(
                blocker.status,
                DischargeBlockerStatus::Completed | DischargeBlockerStatus::Overridden
            )
    }) {
        anyhow::bail!("discharge blockers are still open");
    }

    let at: DateTime<Utc> = observe_db_query(
        "ward.discharge_cases.complete.clock",
        sqlx::query_scalar("SELECT clock_timestamp()").fetch_one(&mut *transaction),
    )
    .await?;
    let row = observe_db_query(
        "ward.discharge_cases.complete.mark_discharge",
        sqlx::query_as::<_, DischargeCompletionContextRow>(
            r#"
        UPDATE discharge_cases
        SET status = $1,
            discharged_at = COALESCE(discharge_cases.discharged_at, $5),
            updated_at = $5
        FROM admission_cases
        WHERE discharge_cases.facility_id = $2
          AND discharge_cases.id = $3
          AND discharge_cases.status = $4
          AND admission_cases.id = discharge_cases.admission_case_id
          AND admission_cases.facility_id = discharge_cases.facility_id
        RETURNING discharge_cases.admission_case_id,
                  admission_cases.bed_id
        "#,
        )
        .bind(codec::encode(DischargeStatus::Completed)?)
        .bind(facility_id)
        .bind(discharge_case_id)
        .bind(codec::encode(DischargeStatus::Requested)?)
        .bind(at)
        .fetch_optional(&mut *transaction),
    )
    .await?;

    let Some(row) = row else {
        return Ok(None);
    };

    observe_db_query(
        "ward.discharge_cases.complete.mark_admission_discharged",
        sqlx::query(
            r#"
        UPDATE admission_cases
        SET status = $1,
            discharged_at = COALESCE(discharged_at, $4),
            updated_at = $4,
            placement_revision = placement_revision + 1
        WHERE facility_id = $2 AND id = $3
        "#,
        )
        .bind(codec::encode(AdmissionStatus::Discharged)?)
        .bind(facility_id)
        .bind(row.admission_case_id)
        .bind(at)
        .execute(&mut *transaction),
    )
    .await?;

    if let Some(bed_id) = row.bed_id {
        observe_db_query(
            "ward.discharge_cases.complete.mark_bed_cleaning",
            sqlx::query(
                r#"
            UPDATE beds
            SET status = $1,
                cleaning_due_at = $4
                    + make_interval(mins => COALESCE(wards.bed_cleaning_minutes_override, 60)),
                updated_at = $4
            FROM wards
            WHERE beds.facility_id = $2
              AND beds.id = $3
              AND wards.id = beds.ward_id
              AND wards.facility_id = beds.facility_id
            "#,
            )
            .bind(codec::encode(BedStatus::Cleaning)?)
            .bind(facility_id)
            .bind(bed_id)
            .bind(at)
            .execute(&mut *transaction),
        )
        .await?;
    }

    super::admission_moves::close_discharge_tx(
        &mut transaction,
        facility_id,
        row.admission_case_id,
        discharge_case_id,
        at,
    )
    .await?;
    super::admission_advisories::retire_pending(
        &mut transaction,
        facility_id,
        row.admission_case_id,
        actor.as_ref(),
        hms_domain::admission_advisories::AdmissionAdvisorySystemReason::AdmissionDischarged,
    )
    .await?;
    let result = discharge_item_by_admission(&mut *transaction, facility_id, admission_id).await?;
    if let Some(actor) = actor.as_ref() {
        super::admission_advisories::closure_deadline(&mut transaction, actor).await?;
    }
    transaction.commit().await?;
    Ok(Some(result))
}

#[derive(Debug)]
pub struct DischargeCancellationContextChanged;

impl std::fmt::Display for DischargeCancellationContextChanged {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the discharge cancellation context changed")
    }
}

impl std::error::Error for DischargeCancellationContextChanged {}

#[derive(Debug)]
pub struct DischargePlacementContextChanged;

impl std::fmt::Display for DischargePlacementContextChanged {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the discharge admission placement changed")
    }
}

impl std::error::Error for DischargePlacementContextChanged {}

#[derive(FromRow)]
struct DischargeCancellationRow {
    discharge_case_id: Uuid,
    admission_case_id: Uuid,
    patient_id: Uuid,
    ward_id: Uuid,
    status: String,
    can_cancel: bool,
    cancellation_revision: i64,
    placement_revision: i64,
    evidence_id: Option<Uuid>,
    cancelled_at: Option<DateTime<Utc>>,
    cancelled_by_user_id: Option<Uuid>,
    reason: Option<String>,
}

pub struct DischargeCancellationScope {
    pub admission_case_id: Uuid,
    pub patient_id: Uuid,
    pub status: DischargeStatus,
}

pub async fn get_discharge_cancellation_scope(
    pool: &PgPool,
    facility_id: Uuid,
    discharge_case_id: Uuid,
) -> anyhow::Result<Option<DischargeCancellationScope>> {
    let row = observe_db_query(
        "ward.discharge_cases.cancellation_scope",
        sqlx::query_as::<_, (Uuid, Uuid, String)>(
            "SELECT admission_case_id, patient_id, status FROM discharge_cases WHERE facility_id = $1 AND id = $2",
        )
        .bind(facility_id)
        .bind(discharge_case_id)
        .fetch_optional(pool),
    )
    .await?;
    row.map(|(admission_case_id, patient_id, status)| {
        Ok(DischargeCancellationScope {
            admission_case_id,
            patient_id,
            status: codec::decode(&status)?,
        })
    })
    .transpose()
}

pub async fn get_discharge_cancellation(
    pool: &PgPool,
    mut actor: super::admission_advisories::AdmissionClosureActor,
    discharge_case_id: Uuid,
    patient_id: Uuid,
) -> anyhow::Result<Option<DischargeCancellationDetail>> {
    let mut transaction = pool.begin().await?;
    super::admission_advisories::verify_closure(&mut transaction, &mut actor).await?;
    let row = observe_db_query(
        "ward.discharge_cases.cancellation_detail",
        sqlx::query_as::<_, DischargeCancellationRow>(
            r#"
            SELECT d.id AS discharge_case_id, d.admission_case_id, d.patient_id, a.ward_id, d.status,
                   d.status = 'requested' AND a.status = 'discharge_pending' AS can_cancel,
                   COALESCE(latest.revision, 0) AS cancellation_revision, a.placement_revision,
                   e.id AS evidence_id, e.cancelled_at, e.cancelled_by_user_id, e.reason
            FROM discharge_cases d
            JOIN admission_cases a ON (a.facility_id, a.id, a.patient_id) = (d.facility_id, d.admission_case_id, d.patient_id)
            LEFT JOIN LATERAL (
                SELECT revision FROM discharge_cancellation_events
                WHERE discharge_case_id = d.id AND facility_id = d.facility_id
                ORDER BY revision DESC LIMIT 1
            ) latest ON true
            LEFT JOIN discharge_cancellation_events e ON e.discharge_case_id = d.id
                AND e.facility_id = d.facility_id AND e.revision = latest.revision
                AND d.status = 'cancelled' AND d.updated_at = e.cancelled_at
            WHERE d.facility_id = $1 AND d.id = $2 AND d.patient_id = $3
            "#,
        )
        .bind(actor.facility_id)
        .bind(discharge_case_id)
        .bind(patient_id)
        .fetch_optional(&mut *transaction),
    )
    .await?;
    super::admission_advisories::closure_deadline(&mut transaction, &actor).await?;
    transaction.commit().await?;
    row.map(|row| {
        let evidence = match (row.evidence_id, row.cancelled_at, row.cancelled_by_user_id) {
            (Some(id), Some(cancelled_at), Some(cancelled_by_user_id)) => {
                Some(DischargeCancellationEvidence {
                    id,
                    cancelled_at,
                    cancelled_by_user_id,
                    cancelled_by_current_user: cancelled_by_user_id == actor.user_id,
                    reason: row.reason,
                })
            }
            _ => None,
        };
        Ok(DischargeCancellationDetail {
            discharge_case_id: row.discharge_case_id,
            admission_case_id: row.admission_case_id,
            patient_id: row.patient_id,
            ward_id: row.ward_id,
            status: codec::decode(&row.status)?,
            can_cancel: row.can_cancel,
            cancellation_revision: row.cancellation_revision,
            placement_revision: row.placement_revision,
            evidence,
        })
    })
    .transpose()
}

pub async fn cancel_discharge(
    pool: &PgPool,
    facility_id: Uuid,
    discharge_case_id: Uuid,
    actor_user_id: Uuid,
) -> anyhow::Result<Option<DischargeCaseListItem>> {
    cancel_discharge_inner(pool, facility_id, discharge_case_id, actor_user_id, None).await
}

pub struct DischargeCancellationCommand<'a> {
    pub discharge_case_id: Uuid,
    pub admission_case_id: Uuid,
    pub patient_id: Uuid,
    pub reason: Option<&'a str>,
    pub expected_revision: Option<i64>,
    pub expected_placement_revision: Option<i64>,
}

impl<'a> DischargeCancellationCommand<'a> {
    fn evidence_reason(&self) -> Option<&'a str> {
        if self.expected_revision.is_some() {
            self.reason
                .map(str::trim)
                .filter(|reason| !reason.is_empty())
        } else {
            self.reason
        }
    }
}

pub async fn cancel_discharge_authorized(
    pool: &PgPool,
    actor: super::admission_advisories::AdmissionClosureActor,
    command: DischargeCancellationCommand<'_>,
) -> anyhow::Result<Option<DischargeCaseListItem>> {
    cancel_discharge_inner(
        pool,
        actor.facility_id,
        command.discharge_case_id,
        actor.user_id,
        Some((actor, command)),
    )
    .await
}

async fn latest_cancellation_revision(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    discharge_case_id: Uuid,
) -> anyhow::Result<i64> {
    Ok(observe_db_query(
        "ward.discharge_cases.cancellation_revision",
        sqlx::query_scalar::<_, i64>(
            "SELECT COALESCE((SELECT revision FROM discharge_cancellation_events WHERE facility_id = $1 AND discharge_case_id = $2 ORDER BY revision DESC LIMIT 1), 0)",
        )
        .bind(facility_id)
        .bind(discharge_case_id)
        .fetch_one(&mut **transaction),
    )
    .await?)
}

async fn cancel_discharge_inner(
    pool: &PgPool,
    facility_id: Uuid,
    discharge_case_id: Uuid,
    actor_user_id: Uuid,
    mut authorization: Option<(
        super::admission_advisories::AdmissionClosureActor,
        DischargeCancellationCommand<'_>,
    )>,
) -> anyhow::Result<Option<DischargeCaseListItem>> {
    let mut transaction = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
        .execute(&mut *transaction)
        .await?;
    let source = observe_db_query(
        "ward.discharge_cases.cancel.lock_discharge",
        sqlx::query_as::<_, (Uuid, Uuid, String)>(
            r#"
            SELECT admission_case_id, patient_id, status FROM discharge_cases
            WHERE facility_id = $1 AND id = $2 FOR UPDATE
            "#,
        )
        .bind(facility_id)
        .bind(discharge_case_id)
        .fetch_optional(&mut *transaction),
    )
    .await?;
    let Some((admission_id, patient_id, status)) = source else {
        return Ok(None);
    };
    if authorization.as_ref().is_some_and(|(_, command)| {
        admission_id != command.admission_case_id || patient_id != command.patient_id
    }) {
        return Err(DischargeCancellationContextChanged.into());
    }

    let admission = observe_db_query(
        "ward.discharge_cases.cancel.lock_admission",
        sqlx::query_as::<_, (String, i64)>(
            "SELECT status, placement_revision FROM admission_cases WHERE facility_id = $1 AND id = $2 AND patient_id = $3 FOR UPDATE",
        )
        .bind(facility_id)
        .bind(admission_id)
        .bind(patient_id)
        .fetch_optional(&mut *transaction),
    )
    .await?;
    if let Some((actor, _)) = authorization.as_mut() {
        super::admission_advisories::verify_closure(&mut transaction, actor).await?;
    }

    let status = codec::decode::<DischargeStatus>(&status)?;
    let command = authorization.as_ref().map(|(_, command)| command);
    if status == DischargeStatus::Completed {
        return Ok(None);
    }
    if status == DischargeStatus::Cancelled {
        if let Some((command, expected)) = command.and_then(|command| {
            command
                .expected_revision
                .map(|revision| (command, revision))
        }) {
            let published_revision = expected
                .checked_add(1)
                .ok_or(DischargeCancellationContextChanged)?;
            let exact_replay = observe_db_query(
                "ward.discharge_cases.cancel.replay",
                sqlx::query_scalar::<_, bool>(
                    r#"
                    SELECT EXISTS (
                        SELECT 1 FROM discharge_cancellation_events e
                        JOIN discharge_cases d ON (d.facility_id, d.id, d.updated_at) = (e.facility_id, e.discharge_case_id, e.cancelled_at)
                        WHERE e.facility_id = $1 AND e.discharge_case_id = $2 AND e.revision = $3
                          AND e.cancelled_by_user_id = $4 AND e.reason IS NOT DISTINCT FROM $5
                          AND d.status = 'cancelled'
                    )
                    "#,
                )
                .bind(facility_id)
                .bind(discharge_case_id)
                .bind(published_revision)
                .bind(actor_user_id)
                .bind(command.evidence_reason())
                .fetch_one(&mut *transaction),
            )
            .await?;
            if !exact_replay {
                return Err(DischargeCancellationContextChanged.into());
            }
        }
        let result =
            discharge_item_by_admission(&mut *transaction, facility_id, admission_id).await?;
        if let Some((actor, _)) = authorization.as_ref() {
            super::admission_advisories::closure_deadline(&mut transaction, actor).await?;
        }
        transaction.commit().await?;
        return Ok(Some(result));
    }
    let Some((admission_status, placement_revision)) = admission else {
        return Err(DischargeAdmissionNotPending.into());
    };
    if admission_status != "discharge_pending" {
        return Err(DischargeAdmissionNotPending.into());
    }

    let revision =
        latest_cancellation_revision(&mut transaction, facility_id, discharge_case_id).await?;
    if command
        .and_then(|command| command.expected_revision)
        .is_some_and(|expected| expected != revision)
    {
        return Err(DischargeCancellationContextChanged.into());
    }
    if command
        .and_then(|command| command.expected_placement_revision)
        .is_some_and(|expected| expected != placement_revision)
    {
        return Err(DischargePlacementContextChanged.into());
    }
    let cancelled_at = observe_db_query(
        "ward.discharge_cases.cancel.mark_discharge",
        sqlx::query_scalar::<_, DateTime<Utc>>(
            r#"
        UPDATE discharge_cases
        SET status = 'cancelled', discharged_at = NULL, updated_at = clock_timestamp()
        WHERE facility_id = $1 AND id = $2 AND status = 'requested'
        RETURNING updated_at
        "#,
        )
        .bind(facility_id)
        .bind(discharge_case_id)
        .fetch_one(&mut *transaction),
    )
    .await?;

    let restored = observe_db_query(
        "ward.discharge_cases.cancel.restore_admission",
        sqlx::query(
            r#"
        UPDATE admission_cases
        SET status = $1,
            discharged_at = NULL,
            updated_at = now()
        WHERE facility_id = $2
          AND id = $3
          AND status = $4
          AND patient_id = $5
        "#,
        )
        .bind(codec::encode(AdmissionStatus::Admitted)?)
        .bind(facility_id)
        .bind(admission_id)
        .bind(codec::encode(AdmissionStatus::DischargePending)?)
        .bind(patient_id)
        .execute(&mut *transaction),
    )
    .await?;
    if restored.rows_affected() == 0 {
        return Err(DischargeAdmissionNotPending.into());
    }

    observe_db_query(
        "ward.discharge_cases.cancel.record_event",
        sqlx::query(
            r#"
            INSERT INTO discharge_cancellation_events (
                id, facility_id, discharge_case_id, admission_case_id, patient_id,
                cancelled_by_user_id, cancelled_at, reason, revision
            )
            VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8)
            "#,
        )
        .bind(facility_id)
        .bind(discharge_case_id)
        .bind(admission_id)
        .bind(patient_id)
        .bind(actor_user_id)
        .bind(cancelled_at)
        .bind(command.and_then(DischargeCancellationCommand::evidence_reason))
        .bind(
            revision
                .checked_add(1)
                .ok_or(DischargeCancellationContextChanged)?,
        )
        .execute(&mut *transaction),
    )
    .await?;

    let result = discharge_item_by_admission(&mut *transaction, facility_id, admission_id).await?;
    if let Some((actor, _)) = authorization.as_ref() {
        super::admission_advisories::closure_deadline(&mut transaction, actor).await?;
    }
    transaction.commit().await?;
    Ok(Some(result))
}

/// Coordinate increases to the live discharge balance on exact invoice
/// provenance, even when a discharge has not yet been requested.
/// An explicit admission takes precedence over encounter and visit fallback.
pub(crate) async fn fence_invoice_balance_increase(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    patient_id: Uuid,
    admission_id: Option<Uuid>,
    encounter_id: Option<Uuid>,
    visit_id: Option<Uuid>,
) -> anyhow::Result<()> {
    let sources = if let Some(id) = admission_id {
        [Some(("admission", id)), None]
    } else {
        [
            encounter_id.map(|id| ("encounter", id)),
            visit_id.map(|id| ("visit", id)),
        ]
    };
    lock_discharge_billing_sources(tx, facility_id, patient_id, sources, false).await
}

async fn lock_discharge_billing_sources(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    patient_id: Uuid,
    sources: [Option<(&str, Uuid)>; 2],
    completing: bool,
) -> anyhow::Result<()> {
    let mut keys: Vec<i64> = sources
        .into_iter()
        .flatten()
        .map(|(source_type, source_id)| {
            let mut hash = Sha256::new();
            hash.update(b"hms.discharge.billing.v1");
            hash.update(facility_id.as_bytes());
            hash.update(patient_id.as_bytes());
            hash.update(source_type.as_bytes());
            hash.update(source_id.as_bytes());
            i64::from_be_bytes(hash.finalize()[..8].try_into().expect("fixed hash size"))
        })
        .collect();
    keys.sort_unstable();
    keys.dedup();
    let sql = if completing {
        "SELECT pg_advisory_xact_lock($1)"
    } else {
        "SELECT pg_advisory_xact_lock_shared($1)"
    };
    for key in keys {
        observe_db_query(
            "ward.discharge_cases.billing_fence",
            sqlx::query(sql).bind(key).execute(&mut **tx),
        )
        .await?;
    }
    Ok(())
}

/// Match the independent invoice branch of the discharge clearance query.
pub(crate) async fn fence_independent_invoice_issue(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    facility_id: Uuid,
    patient_id: Uuid,
    encounter_id: Option<Uuid>,
    visit_id: Option<Uuid>,
) -> anyhow::Result<()> {
    // Preserve discharge-row ordering when a request already exists. Take
    // this lock before the episode lock, matching completion's order.
    let _ = observe_db_query(
        "ward.discharge_cases.fence_independent_invoice_issue",
        sqlx::query_scalar::<_, Uuid>(
            r#"
            SELECT discharge_cases.id
            FROM admission_cases
            JOIN discharge_cases
              ON discharge_cases.admission_case_id = admission_cases.id
             AND discharge_cases.facility_id = admission_cases.facility_id
             AND discharge_cases.patient_id = admission_cases.patient_id
            WHERE admission_cases.facility_id = $1
              AND admission_cases.patient_id = $2
              AND admission_cases.status = 'discharge_pending'
              AND discharge_cases.status = 'requested'
              AND (
                  COALESCE(discharge_cases.encounter_id, admission_cases.encounter_id) = $3
                  OR (
                      COALESCE(discharge_cases.encounter_id, admission_cases.encounter_id) IS NULL
                      AND COALESCE(discharge_cases.visit_id, admission_cases.visit_id) = $4
                  )
              )
            FOR SHARE OF discharge_cases
            "#,
        )
        .bind(facility_id)
        .bind(patient_id)
        .bind(encounter_id)
        .bind(visit_id)
        .fetch_optional(&mut **transaction),
    )
    .await?;

    // An invoice can start while there is no discharge row to lock. Retain
    // the same episode keys that completion locks before reading balances.
    fence_invoice_balance_increase(
        transaction,
        facility_id,
        patient_id,
        None,
        encounter_id,
        visit_id,
    )
    .await
}

fn discharge_query() -> QueryBuilder<'static, Postgres> {
    QueryBuilder::<Postgres>::new(format!(
        r#"
        SELECT discharge_cases.id,
               discharge_cases.admission_case_id,
               discharge_cases.patient_id,
               COALESCE(discharge_encounter.id, admission_encounter.id) AS encounter_id,
               discharge_visit.id AS visit_id,
               patients.patient_code,
               patients.first_name || ' ' || patients.last_name AS patient_display_name,
               admission_cases.ward_id,
               wards.name AS ward_name,
               discharge_cases.status,
               discharge_cases.requested_at,
               discharge_cases.discharged_at,
               discharge_cases.nursing_release_education,
               discharge_cases.nursing_release_instructions,
               discharge_cases.nursing_released_at,
               pharmacy_sources.required AS pharmacy_required,
               summary_sources.completed_at AS discharge_summary_posted_at,
               pharmacy_sources.completed_at AS pharmacy_dispensed_at,
               COALESCE(invoice_sources.invoice_count, 0) AS invoice_count,
               invoice_sources.patient_balance_due_minor,
               invoice_sources.finance_pending,
               invoice_sources.currency AS invoice_currency,
               holds.discharge_summary_hold_reason,
               holds.nursing_release_hold_reason,
               holds.pharmacy_clearance_hold_reason,
               holds.billing_clearance_hold_reason,
               overrides.discharge_summary_override_reason,
               overrides.nursing_release_override_reason,
               overrides.pharmacy_clearance_override_reason,
               invoice_sources.billing_clearance_override_reason
        FROM discharge_cases
        JOIN patients
          ON patients.id = discharge_cases.patient_id
         AND patients.facility_id = discharge_cases.facility_id
        JOIN admission_cases
          ON admission_cases.id = discharge_cases.admission_case_id
         AND admission_cases.facility_id = discharge_cases.facility_id
         AND admission_cases.patient_id = discharge_cases.patient_id
        LEFT JOIN encounters AS discharge_encounter
          ON discharge_encounter.id = discharge_cases.encounter_id
         AND discharge_encounter.facility_id = discharge_cases.facility_id
         AND discharge_encounter.patient_id = discharge_cases.patient_id
        LEFT JOIN encounters AS admission_encounter
          ON (admission_encounter.facility_id,admission_encounter.patient_id,admission_encounter.id)
             = (admission_cases.facility_id,admission_cases.patient_id,admission_cases.encounter_id)
        LEFT JOIN visits AS discharge_visit
          ON discharge_visit.id = discharge_cases.visit_id
         AND discharge_visit.facility_id = discharge_cases.facility_id
         AND discharge_visit.patient_id = discharge_cases.patient_id
        JOIN wards
          ON wards.id = admission_cases.ward_id
         AND wards.facility_id = admission_cases.facility_id
        CROSS JOIN LATERAL (
            SELECT medical_discharge_summary_clearance(
                discharge_cases.facility_id, discharge_cases.id, admission_cases.id, discharge_cases.patient_id,
                COALESCE(discharge_cases.encounter_id, admission_cases.encounter_id),
                COALESCE(discharge_cases.visit_id, admission_cases.visit_id)
            ) AS completed_at
        ) summary_sources
        CROSS JOIN LATERAL discharge_prescription_supply_clearance(
            discharge_cases.facility_id, discharge_cases.id, discharge_cases.admission_case_id,
            discharge_cases.patient_id, discharge_cases.pharmacy_required
        ) pharmacy_sources
        LEFT JOIN LATERAL (
            SELECT count(*) AS invoice_count,
                   CASE WHEN count(*) = 0 THEN 0
                        WHEN min(currency) = max(currency) AND count(patient_due) = count(*)
                         AND sum(patient_due) <= 9223372036854775807 THEN sum(patient_due)::bigint
                   END AS patient_balance_due_minor,
                   CASE WHEN min(currency) = max(currency) THEN max(currency) END AS currency,
                   COALESCE(bool_or(patient_due IS NULL OR patient_due > 0), false) AS finance_pending,
                   CASE WHEN max(approved_revision) IS NOT NULL AND max(approved_revision) = {BILLING_REVISION}
                        THEN max(exception_reason) END AS billing_clearance_override_reason
            FROM LATERAL ({DISCHARGE_INVOICES}) evidence
        ) invoice_sources ON true
        LEFT JOIN (
            SELECT discharge_case_id,
                   max(reason) FILTER (WHERE blocker_type = 'discharge_summary' AND released_at IS NULL)
                       AS discharge_summary_hold_reason,
                   max(reason) FILTER (WHERE blocker_type = 'nursing_release' AND released_at IS NULL)
                       AS nursing_release_hold_reason,
                   max(reason) FILTER (WHERE blocker_type = 'pharmacy_clearance' AND released_at IS NULL)
                       AS pharmacy_clearance_hold_reason,
                   max(reason) FILTER (WHERE blocker_type = 'billing_clearance' AND released_at IS NULL)
                       AS billing_clearance_hold_reason
            FROM discharge_blocker_holds
            GROUP BY discharge_case_id
        ) holds ON holds.discharge_case_id = discharge_cases.id
        LEFT JOIN (
            SELECT discharge_case_id,
                   max(reason) FILTER (WHERE blocker_type = 'discharge_summary')
                       AS discharge_summary_override_reason,
                   max(reason) FILTER (WHERE blocker_type = 'nursing_release')
                       AS nursing_release_override_reason,
                   max(reason) FILTER (WHERE blocker_type = 'pharmacy_clearance')
                       AS pharmacy_clearance_override_reason
            FROM discharge_blocker_overrides
            GROUP BY discharge_case_id
        ) overrides ON overrides.discharge_case_id = discharge_cases.id
        "#
    ))
}

async fn discharge_item_by_admission<'e, E>(
    executor: E,
    facility_id: Uuid,
    admission_case_id: Uuid,
) -> anyhow::Result<DischargeCaseListItem>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    let mut query = discharge_query();
    query.push(" WHERE discharge_cases.facility_id = ");
    query.push_bind(facility_id);
    query.push(" AND discharge_cases.admission_case_id = ");
    query.push_bind(admission_case_id);
    let row = observe_db_query(
        "ward.discharge_cases.get_by_admission",
        query
            .build_query_as::<DischargeCaseRow>()
            .fetch_one(executor),
    )
    .await?;
    discharge_from_row(row)
}

fn discharge_from_row(row: DischargeCaseRow) -> anyhow::Result<DischargeCaseListItem> {
    let blockers = blockers_from_row(&row)?;
    let currency = row.invoice_currency;
    Ok(DischargeCaseListItem {
        id: row.id,
        admission_case_id: row.admission_case_id,
        patient_id: row.patient_id,
        encounter_id: row.encounter_id,
        visit_id: row.visit_id,
        patient_code: row.patient_code,
        patient_display_name: row.patient_display_name,
        ward_id: row.ward_id,
        ward_name: row.ward_name,
        status: codec::decode(&row.status)?,
        requested_at: row.requested_at,
        discharged_at: row.discharged_at,
        blockers,
        invoice_summary: DischargeInvoiceSummary {
            invoice_count: row.invoice_count,
            patient_balance_due: row
                .patient_balance_due_minor
                .map(format_minor_amount)
                .unwrap_or_else(|| "See discharge billing".to_owned()),
            patient_balance_due_minor: row.patient_balance_due_minor,
            currency,
        },
        schedule_follow_up_action: DischargeWorkflowAction {
            label: "Schedule follow-up".to_owned(),
            path: format!("/appointments/create?patient={}", row.patient_id),
        },
    })
}

fn blockers_from_row(row: &DischargeCaseRow) -> anyhow::Result<Vec<DischargeBlocker>> {
    let mut blockers = vec![
        blocker(
            row,
            DischargeBlockerKind::DischargeSummary,
            "Discharge summary",
            if let Some(encounter) = row.encounter_id {
                format!("/patients/{}?action=medical_discharge_summary&summary_case={}&visit={encounter}", row.patient_id, row.id)
            } else {
                format!(
                    "/ward-board?view=discharge&patient={}&case={}",
                    row.patient_id, row.id
                )
            },
            row.discharge_summary_posted_at,
            row.discharge_summary_hold_reason.clone(),
            row.discharge_summary_override_reason.clone(),
        )?,
        blocker(
            row,
            DischargeBlockerKind::NursingRelease,
            "Nursing release",
            format!(
                "/ward-board?view=discharge&patient={}&case={}",
                row.patient_id, row.id
            ),
            nursing_completed_at(row),
            row.nursing_release_hold_reason.clone(),
            row.nursing_release_override_reason.clone(),
        )?,
        blocker(
            row,
            DischargeBlockerKind::BillingClearance,
            "Billing follow-up",
            format!("/billing/discharges?case={}", row.id),
            (!row.finance_pending).then_some(row.requested_at),
            row.billing_clearance_hold_reason.clone(),
            row.billing_clearance_override_reason.clone(),
        )?,
    ];

    if row.pharmacy_required {
        blockers.push(blocker(
            row,
            DischargeBlockerKind::PharmacyClearance,
            "Pharmacy dispense",
            format!(
                "/pharmacy/dispensing?patient={}&discharge={}",
                row.patient_id, row.id
            ),
            row.pharmacy_dispensed_at,
            row.pharmacy_clearance_hold_reason.clone(),
            row.pharmacy_clearance_override_reason.clone(),
        )?);
    }

    Ok(blockers)
}

fn nursing_completed_at(row: &DischargeCaseRow) -> Option<DateTime<Utc>> {
    let education_done = row
        .nursing_release_education
        .as_ref()
        .is_some_and(|value| !value.trim().is_empty());
    let instructions_done = row
        .nursing_release_instructions
        .as_ref()
        .is_some_and(|value| !value.trim().is_empty());
    (education_done && instructions_done)
        .then_some(row.nursing_released_at)
        .flatten()
}

fn blocker(
    row: &DischargeCaseRow,
    kind: DischargeBlockerKind,
    label: &str,
    path: String,
    completed_at: Option<DateTime<Utc>>,
    hold_reason: Option<String>,
    override_reason: Option<String>,
) -> anyhow::Result<DischargeBlocker> {
    let status = if completed_at.is_some() {
        DischargeBlockerStatus::Completed
    } else if override_reason.is_some() {
        DischargeBlockerStatus::Overridden
    } else if hold_reason.is_some()
        && matches!(
            kind,
            DischargeBlockerKind::BillingClearance | DischargeBlockerKind::PharmacyClearance
        )
    {
        DischargeBlockerStatus::Held
    } else {
        DischargeBlockerStatus::Pending
    };
    let encoded_kind = codec::encode(kind)?;
    Ok(DischargeBlocker {
        id: format!("{}:{encoded_kind}", row.id),
        blocker_type: kind,
        status,
        blocking: kind != DischargeBlockerKind::BillingClearance,
        workflow_label: label.to_owned(),
        workflow_path: path,
        hold_reason,
        override_reason,
        completed_at,
        requires_reauth_for_override: true,
    })
}

fn format_minor_amount(value: i64) -> String {
    let major = value / 100;
    let minor = (value.abs() % 100) as u8;
    format!("{major}.{minor:02}")
}
