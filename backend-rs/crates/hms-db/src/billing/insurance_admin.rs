use hms_domain::billing::insurance_admin::{
    InsuranceChangeReceipt, InsuranceRecord, InsuranceRecordFields, InsuranceRecordKind,
    RecordInsuranceChangeRequest,
};
use hms_domain::deployment::{FeatureKey, PermissionCode};
use serde::{Deserialize, Serialize};
use sqlx::types::Json;
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::assurance::{self, BusinessFactorActor, FactorError};
use crate::{codec, PgPool};

type Tx<'a> = Transaction<'a, Postgres>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InsuranceChangeError {
    NotFound,
    InvalidInput,
    IdentityChanged,
    VersionChanged,
    InactiveParent,
    IdentifierInUse,
    RequestConflict,
}

impl std::fmt::Display for InsuranceChangeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("The insurance record change could not be accepted.")
    }
}
impl std::error::Error for InsuranceChangeError {}

#[derive(FromRow)]
struct RecordRow {
    id: Uuid,
    version: i32,
    is_active: bool,
    fields: Json<InsuranceRecordFields>,
}

impl From<RecordRow> for InsuranceRecord {
    fn from(value: RecordRow) -> Self {
        Self {
            id: value.id,
            version: value.version,
            is_active: value.is_active,
            fields: value.fields.0,
        }
    }
}

const PROVIDER: &str = "SELECT record.id, record.version, record.is_active,
    jsonb_build_object('kind', 'provider', 'code', record.code, 'name', record.name,
                       'payer_type', record.payer_type) AS fields
    FROM insurance_providers AS record";
const PLAN: &str = "SELECT record.id, record.version, record.is_active,
    jsonb_build_object('kind', 'plan', 'provider_id', record.provider_id, 'code', record.code,
                       'name', record.name, 'coverage_percentage', record.coverage_percentage) AS fields
    FROM insurance_plans AS record
    JOIN insurance_providers AS provider ON provider.id = record.provider_id
        AND provider.facility_id = record.facility_id";
const PATIENT_POLICY: &str = "SELECT record.id, record.version, record.is_active,
    jsonb_build_object('kind', 'patient_policy', 'patient_id', record.patient_id,
        'plan_id', record.plan_id, 'policy_number', record.policy_number, 'member_id', record.member_id,
        'subscriber_number', record.subscriber_number, 'valid_from', record.valid_from,
        'valid_until', record.valid_until) AS fields
    FROM patient_insurances AS record
    JOIN patients AS patient ON patient.id = record.patient_id AND patient.facility_id = record.facility_id
    JOIN insurance_plans AS plan ON plan.id = record.plan_id AND plan.facility_id = record.facility_id
    JOIN insurance_providers AS provider ON provider.id = plan.provider_id
        AND provider.facility_id = record.facility_id";

async fn record_by_id(
    tx: &mut Tx<'_>,
    facility_id: Uuid,
    kind: InsuranceRecordKind,
    id: Uuid,
    lock: bool,
    patient_id: Option<Uuid>,
) -> anyhow::Result<InsuranceRecord> {
    let source = match kind {
        InsuranceRecordKind::Provider => PROVIDER,
        InsuranceRecordKind::Plan => PLAN,
        InsuranceRecordKind::PatientPolicy => PATIENT_POLICY,
    };
    let lock = if lock { " FOR UPDATE OF record" } else { "" };
    let patient = if kind == InsuranceRecordKind::PatientPolicy {
        " AND ($3::uuid IS NULL OR record.patient_id = $3)"
    } else {
        " AND $3::uuid IS NULL"
    };
    let query = format!("{source} WHERE record.facility_id = $1 AND record.id = $2{patient}{lock}");
    let row = sqlx::query_as::<_, RecordRow>(&query)
        .bind(facility_id)
        .bind(id)
        .bind(patient_id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or(InsuranceChangeError::NotFound)?;
    Ok(row.into())
}

async fn authorize(
    tx: &mut Tx<'_>,
    actor: &mut BusinessFactorActor,
    permission: PermissionCode,
) -> anyhow::Result<()> {
    assurance::require_read_session_tx(tx, &mut actor.identity).await?;
    assurance::require_current_feature_tx(tx, &actor.identity, FeatureKey::Billing).await?;
    let allowed: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM effective_user_permissions WHERE user_id = $1 AND permission_code = $2)
             AND EXISTS (SELECT 1 FROM effective_user_permissions WHERE user_id = $1 AND permission_code = 'patient.demographics.view')
             AND EXISTS (SELECT 1 FROM effective_user_patient_visibility WHERE user_id = $1 AND visibility = 'demographics')",
    )
    .bind(actor.identity.user_id)
    .bind(codec::encode(permission)?)
    .fetch_one(&mut **tx)
    .await?;
    if !allowed {
        return Err(FactorError::AuthorizationExpired.into());
    }
    crate::network::require_publication_tx(
        tx,
        actor.identity.facility_id,
        actor.resolved_network_policy_version,
    )
    .await
}

async fn require_patient(
    tx: &mut Tx<'_>,
    facility_id: Uuid,
    id: Option<Uuid>,
) -> anyhow::Result<()> {
    if let Some(id) = id {
        sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM patients WHERE facility_id = $1 AND id = $2 FOR SHARE",
        )
        .bind(facility_id)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or(InsuranceChangeError::NotFound)?;
    }
    Ok(())
}

pub async fn detail(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    kind: InsuranceRecordKind,
    id: Uuid,
) -> anyhow::Result<InsuranceRecord> {
    let mut tx = pool.begin().await?;
    authorize(&mut tx, &mut actor, PermissionCode::BillingView).await?;
    let record = record_by_id(&mut tx, actor.identity.facility_id, kind, id, false, None).await?;
    require_patient(
        &mut tx,
        actor.identity.facility_id,
        record.fields.patient_id(),
    )
    .await?;
    assurance::check_session_deadline_tx(&mut tx, actor.identity.valid_until).await?;
    tx.commit().await?;
    Ok(record)
}

#[derive(FromRow)]
struct ReceiptRow {
    patient_id: Option<Uuid>,
    record_id: Uuid,
    record_kind: String,
    reviewed_input: Json<ReviewSnapshot>,
    result: Json<InsuranceRecord>,
}

// Input fields match the saved result exactly; retain one copy of patient
// identifiers and reconstruct the original wire input on protected receipt reads.
#[derive(Deserialize, Serialize)]
struct ReviewSnapshot {
    id: Option<Uuid>,
    expected_version: Option<i32>,
}

async fn find_receipt(
    tx: &mut Tx<'_>,
    actor: &BusinessFactorActor,
    id: Uuid,
) -> anyhow::Result<Option<InsuranceChangeReceipt>> {
    let Some(row) = sqlx::query_as::<_, ReceiptRow>(
        "SELECT patient_id, record_id, record_kind, reviewed_input, result FROM insurance_record_changes
         WHERE facility_id = $1 AND recorded_by_user_id = $2 AND client_request_id = $3",
    )
    .bind(actor.identity.facility_id)
    .bind(actor.identity.user_id)
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    else {
        return Ok(None);
    };
    let result = row.result.0;
    let review = row.reviewed_input.0;
    if row.patient_id != result.fields.patient_id()
        || row.record_id != result.id
        || codec::decode::<InsuranceRecordKind>(&row.record_kind)? != result.fields.kind()
        || match (review.id, review.expected_version) {
            (None, None) => result.version != 1,
            (Some(record_id), Some(version)) => {
                record_id != result.id
                    || (result.version != version && version.checked_add(1) != Some(result.version))
            }
            _ => true,
        }
    {
        anyhow::bail!("insurance receipt data is inconsistent");
    }
    require_patient(tx, actor.identity.facility_id, row.patient_id).await?;
    Ok(Some(InsuranceChangeReceipt {
        client_request_id: id,
        recorded_by_user_id: actor.identity.user_id,
        reviewed_input: RecordInsuranceChangeRequest {
            client_request_id: id,
            id: review.id,
            expected_version: review.expected_version,
            is_active: result.is_active,
            fields: result.fields.clone(),
        },
        result,
    }))
}

pub async fn own_receipt(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    id: Uuid,
) -> anyhow::Result<InsuranceChangeReceipt> {
    let mut tx = pool.begin().await?;
    authorize(&mut tx, &mut actor, PermissionCode::BillingManage).await?;
    let receipt = find_receipt(&mut tx, &actor, id)
        .await?
        .ok_or(InsuranceChangeError::NotFound)?;
    assurance::check_session_deadline_tx(&mut tx, actor.identity.valid_until).await?;
    tx.commit().await?;
    Ok(receipt)
}

fn text(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value == value.trim()
        && value.chars().count() <= max
        && !value.chars().any(char::is_control)
}

fn validate(
    fields: &InsuranceRecordFields,
    prior: Option<&InsuranceRecordFields>,
) -> anyhow::Result<()> {
    use InsuranceRecordFields::*;
    let valid = match (fields, prior) {
        (
            Provider {
                code,
                name,
                payer_type,
            },
            Some(Provider {
                code: old_code,
                name: old_name,
                payer_type: old_type,
            }),
        ) => {
            if code != old_code || payer_type != old_type {
                return Err(InsuranceChangeError::IdentityChanged.into());
            }
            name == old_name || text(name, 100)
        }
        (
            Provider {
                code,
                name,
                payer_type,
            },
            None,
        ) => {
            text(code, 20)
                && text(name, 100)
                && matches!(
                    payer_type.as_str(),
                    "nhis" | "commercial" | "private" | "other"
                )
        }
        (
            Plan {
                provider_id,
                code,
                name,
                coverage_percentage,
            },
            Some(Plan {
                provider_id: old_provider,
                code: old_code,
                name: old_name,
                coverage_percentage: old_rate,
            }),
        ) => {
            if provider_id != old_provider || code != old_code {
                return Err(InsuranceChangeError::IdentityChanged.into());
            }
            (name == old_name || text(name, 100))
                && (coverage_percentage == old_rate || (0..=100).contains(coverage_percentage))
        }
        (
            Plan {
                provider_id,
                code,
                name,
                coverage_percentage,
            },
            None,
        ) => {
            !provider_id.is_nil()
                && text(code, 20)
                && text(name, 100)
                && (0..=100).contains(coverage_percentage)
        }
        (
            PatientPolicy {
                patient_id,
                plan_id,
                policy_number,
                member_id,
                subscriber_number,
                valid_from,
                valid_until,
            },
            old,
        ) => {
            if old
                .and_then(InsuranceRecordFields::patient_id)
                .is_some_and(|id| id != *patient_id)
            {
                return Err(InsuranceChangeError::IdentityChanged.into());
            }
            let acceptable = !patient_id.is_nil()
                && !plan_id.is_nil()
                && text(policy_number, 50)
                && member_id.as_deref().is_none_or(|value| text(value, 50))
                && subscriber_number
                    .as_deref()
                    .is_none_or(|value| text(value, 50))
                && valid_until.is_none_or(|end| end >= *valid_from);
            old == Some(fields) || acceptable
        }
        _ => false,
    };
    if !valid {
        return Err(InsuranceChangeError::InvalidInput.into());
    }
    Ok(())
}

async fn require_active_link(
    tx: &mut Tx<'_>,
    facility_id: Uuid,
    request: &RecordInsuranceChangeRequest,
    before: Option<&InsuranceRecord>,
) -> anyhow::Result<()> {
    use InsuranceRecordFields::*;
    let old = before.map(|value| &value.fields);
    let activating = request.is_active && !before.is_some_and(|value| value.is_active);
    let link = match &request.fields {
        Plan { provider_id, .. } if activating => sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM insurance_providers WHERE facility_id = $1 AND id = $2 AND is_active FOR SHARE",
        ).bind(facility_id).bind(provider_id).fetch_optional(&mut **tx).await?,
        PatientPolicy { plan_id, .. } if activating || !matches!(old, Some(PatientPolicy { plan_id: prior, .. }) if prior == plan_id) =>
            sqlx::query_scalar::<_, Uuid>(
                "SELECT plan.id FROM insurance_plans AS plan JOIN insurance_providers AS provider
                 ON provider.facility_id = plan.facility_id AND provider.id = plan.provider_id
                 WHERE plan.facility_id = $1 AND plan.id = $2 AND plan.is_active AND provider.is_active
                 FOR SHARE OF plan, provider",
            ).bind(facility_id).bind(plan_id).fetch_optional(&mut **tx).await?,
        _ => return Ok(()),
    };
    link.ok_or(InsuranceChangeError::InactiveParent)?;
    Ok(())
}

async fn save_record(
    tx: &mut Tx<'_>,
    facility_id: Uuid,
    id: Uuid,
    request: &RecordInsuranceChangeRequest,
) -> anyhow::Result<()> {
    use InsuranceRecordFields::*;
    let result = match (&request.fields, request.id) {
        (Provider { code, name, payer_type }, None) => sqlx::query(
            "INSERT INTO insurance_providers (id, facility_id, code, name, payer_type) VALUES ($1, $2, $3, $4, $5)",
        ).bind(id).bind(facility_id).bind(code).bind(name).bind(payer_type).execute(&mut **tx).await,
        (Provider { name, .. }, Some(_)) => sqlx::query(
            "UPDATE insurance_providers SET name = $3, is_active = $4, version = version + 1, updated_at = clock_timestamp()
             WHERE facility_id = $2 AND id = $1",
        ).bind(id).bind(facility_id).bind(name).bind(request.is_active).execute(&mut **tx).await,
        (Plan { provider_id, code, name, coverage_percentage }, None) => sqlx::query(
            "INSERT INTO insurance_plans (id, facility_id, provider_id, code, name, coverage_percentage) VALUES ($1, $2, $3, $4, $5, $6)",
        ).bind(id).bind(facility_id).bind(provider_id).bind(code).bind(name).bind(coverage_percentage).execute(&mut **tx).await,
        (Plan { name, coverage_percentage, .. }, Some(_)) => sqlx::query(
            "UPDATE insurance_plans SET name = $3, coverage_percentage = $4, is_active = $5,
             version = version + 1, updated_at = clock_timestamp() WHERE facility_id = $2 AND id = $1",
        ).bind(id).bind(facility_id).bind(name).bind(coverage_percentage).bind(request.is_active).execute(&mut **tx).await,
        (PatientPolicy { patient_id, plan_id, policy_number, member_id, subscriber_number, valid_from, valid_until }, None) => sqlx::query(
            "INSERT INTO patient_insurances (id, facility_id, patient_id, plan_id, policy_number, member_id,
             subscriber_number, valid_from, valid_until) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        ).bind(id).bind(facility_id).bind(patient_id).bind(plan_id).bind(policy_number).bind(member_id)
            .bind(subscriber_number).bind(valid_from).bind(valid_until).execute(&mut **tx).await,
        (PatientPolicy { patient_id, plan_id, policy_number, member_id, subscriber_number, valid_from, valid_until }, Some(_)) => sqlx::query(
            "UPDATE patient_insurances SET plan_id = $3, policy_number = $4, member_id = $5, subscriber_number = $6,
             valid_from = $7, valid_until = $8, is_active = $9, version = version + 1, updated_at = clock_timestamp()
             WHERE facility_id = $2 AND id = $1 AND patient_id = $10",
        ).bind(id).bind(facility_id).bind(plan_id).bind(policy_number).bind(member_id).bind(subscriber_number)
            .bind(valid_from).bind(valid_until).bind(request.is_active).bind(patient_id).execute(&mut **tx).await,
    };
    match result {
        Ok(result) if result.rows_affected() == 1 => Ok(()),
        Ok(_) => Err(InsuranceChangeError::NotFound.into()),
        Err(sqlx::Error::Database(error)) if error.is_unique_violation() => {
            Err(InsuranceChangeError::IdentifierInUse.into())
        }
        Err(error) => Err(error.into()),
    }
}

pub async fn record_change(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    request: RecordInsuranceChangeRequest,
) -> anyhow::Result<InsuranceChangeReceipt> {
    if request.client_request_id.is_nil()
        || request.id.is_some_and(|id| id.is_nil())
        || !matches!(
            (request.id, request.expected_version),
            (Some(_), Some(1..)) | (None, None)
        )
        || (request.id.is_none() && !request.is_active)
    {
        return Err(InsuranceChangeError::InvalidInput.into());
    }
    let mut tx = pool.begin().await?;
    authorize(&mut tx, &mut actor, PermissionCode::BillingManage).await?;
    let facility_id = actor.identity.facility_id;
    let user_id = actor.identity.user_id;
    let request_lock = format!(
        "insurance:{facility_id}:{user_id}:{}",
        request.client_request_id
    );
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(request_lock)
        .execute(&mut *tx)
        .await?;
    if let Some(receipt) = find_receipt(&mut tx, &actor, request.client_request_id).await? {
        if receipt.reviewed_input != request {
            return Err(InsuranceChangeError::RequestConflict.into());
        }
        assurance::check_session_deadline_tx(&mut tx, actor.identity.valid_until).await?;
        tx.commit().await?;
        return Ok(receipt);
    }
    let kind = request.fields.kind();
    let patient_id = request.fields.patient_id();
    let before = match request.id {
        Some(id) => Some(record_by_id(&mut tx, facility_id, kind, id, true, patient_id).await?),
        None => None,
    };
    if before.as_ref().map(|record| record.version) != request.expected_version {
        return Err(InsuranceChangeError::VersionChanged.into());
    }
    validate(
        &request.fields,
        before.as_ref().map(|record| &record.fields),
    )?;
    if request.is_active && before.as_ref().is_some_and(|record| !record.is_active) {
        validate(&request.fields, None)?;
    }
    require_patient(&mut tx, facility_id, patient_id).await?;
    require_active_link(&mut tx, facility_id, &request, before.as_ref()).await?;
    let id = request.id.unwrap_or_else(Uuid::new_v4);
    let result = match before.as_ref() {
        Some(old) if old.fields == request.fields && old.is_active == request.is_active => {
            old.clone()
        }
        _ => {
            save_record(&mut tx, facility_id, id, &request).await?;
            record_by_id(&mut tx, facility_id, kind, id, false, patient_id).await?
        }
    };
    if result.fields != request.fields || result.is_active != request.is_active {
        anyhow::bail!("the saved insurance record differs from the reviewed fields");
    }
    sqlx::query(
        "INSERT INTO insurance_record_changes (facility_id, recorded_by_user_id, client_request_id,
         record_kind, record_id, patient_id, reviewed_input, prior_record, result)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    )
    .bind(facility_id)
    .bind(user_id)
    .bind(request.client_request_id)
    .bind(codec::encode(kind)?)
    .bind(id)
    .bind(patient_id)
    .bind(Json(ReviewSnapshot {
        id: request.id,
        expected_version: request.expected_version,
    }))
    .bind(before.as_ref().map(Json))
    .bind(Json(&result))
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO audit_events (id, facility_id, actor_user_id, request_id, event_type, resource_type, resource_id, metadata)
         VALUES (gen_random_uuid(), $1, $2, $3, 'billing.insurance_record.recorded', 'insurance_record', $4, $5)",
    )
    .bind(facility_id).bind(user_id).bind(&actor.identity.request_id).bind(id)
    .bind(Json(serde_json::json!({ "kind": kind, "version": result.version, "is_active": result.is_active })))
    .execute(&mut *tx).await?;
    assurance::check_session_deadline_tx(&mut tx, actor.identity.valid_until).await?;
    tx.commit().await?;
    Ok(InsuranceChangeReceipt {
        client_request_id: request.client_request_id,
        recorded_by_user_id: user_id,
        reviewed_input: request,
        result,
    })
}
