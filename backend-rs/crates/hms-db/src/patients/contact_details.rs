use crate::clinical::{medication_access, prescription_courses};
use crate::{codec, PgPool};
use chrono::{DateTime, Utc};
use hms_domain::deployment::{FeatureKey, PermissionCode};
use hms_domain::patients::{PatientContactDetails, UpdatePatientContactDetailsRequest};
use hms_observability::observe_db_query;
use serde_json::json;
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

type Tx<'a> = Transaction<'a, Postgres>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PatientContactError {
    AuthorityExpired,
    VersionChanged,
}

impl std::fmt::Display for PatientContactError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::AuthorityExpired => "Current authority for patient contact details is required.",
            Self::VersionChanged => "Patient contact details changed. Reload and review them.",
        })
    }
}
impl std::error::Error for PatientContactError {}

#[derive(FromRow)]
struct ContactDetailsRow {
    patient_id: Uuid,
    version: Option<Uuid>,
    email: Option<String>,
    phone_number: Option<String>,
    address_line1: Option<String>,
    address_line2: Option<String>,
    city: Option<String>,
    state: Option<String>,
    postal_code: Option<String>,
    country: Option<String>,
    emergency_contact_name: Option<String>,
    emergency_contact_phone: Option<String>,
    emergency_contact_relationship: Option<String>,
}

impl From<ContactDetailsRow> for PatientContactDetails {
    fn from(row: ContactDetailsRow) -> Self {
        Self {
            patient_id: row.patient_id,
            version: row.version,
            email: row.email,
            phone_number: row.phone_number,
            address_line1: row.address_line1,
            address_line2: row.address_line2,
            city: row.city,
            state: row.state,
            postal_code: row.postal_code,
            country: row.country,
            emergency_contact_name: row.emergency_contact_name,
            emergency_contact_phone: row.emergency_contact_phone,
            emergency_contact_relationship: row.emergency_contact_relationship,
        }
    }
}

async fn bounded_transaction(pool: &PgPool) -> anyhow::Result<Tx<'_>> {
    let mut tx = pool.begin().await?;
    sqlx::query(
        "SELECT set_config('lock_timeout', '100ms', true),
                set_config('statement_timeout', '750ms', true)",
    )
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

async fn retain_authority(
    tx: &mut Tx<'_>,
    actor: &mut prescription_courses::PrescriptionActor,
    update: bool,
) -> anyhow::Result<()> {
    if actor.authorization.is_none() {
        return Err(PatientContactError::AuthorityExpired.into());
    }
    prescription_courses::verify_actor(tx, actor).await?;
    let proof = actor
        .authorization
        .as_mut()
        .ok_or(PatientContactError::AuthorityExpired)?;
    medication_access::require_current_features_tx(
        tx,
        actor.facility_id,
        proof.active_profile,
        &[FeatureKey::Patients],
    )
    .await?;

    let mut required = vec![codec::encode(PermissionCode::PatientDemographicsView)?];
    if update {
        required.push(codec::encode(PermissionCode::PatientUpdate)?);
    }
    let (allowed, boundary): (bool, Option<DateTime<Utc>>) = observe_db_query(
        "patient.contact.authority",
        sqlx::query_as(
            r#"
            WITH point AS MATERIALIZED (SELECT clock_timestamp() AS at),
            effective AS (
                SELECT permission_code FROM user_permissions WHERE user_id = $2
                UNION
                SELECT p.permission_code FROM permission_assignments p CROSS JOIN point
                WHERE p.facility_id = $1 AND p.grantee_user_id = $2
                  AND p.scope_type = 'facility' AND p.scope_id IS NULL AND p.status = 'active'
                  AND p.starts_at <= point.at AND (p.ends_at IS NULL OR p.ends_at > point.at)
                UNION
                SELECT d.permission_code FROM delegations d CROSS JOIN point
                WHERE d.facility_id = $1 AND d.delegate_user_id = $2 AND d.status = 'active'
                  AND d.starts_at <= point.at AND (d.ends_at IS NULL OR d.ends_at > point.at)
            )
            SELECT NOT EXISTS (
                SELECT 1 FROM unnest($3::text[]) AS required(code)
                WHERE NOT EXISTS (SELECT 1 FROM effective WHERE permission_code = required.code)
            )
            AND EXISTS (
                SELECT 1 FROM user_patient_visibility
                WHERE user_id = $2 AND visibility = 'demographics'
            )
            AND EXISTS (
                SELECT 1 FROM user_features
                WHERE user_id = $2 AND feature_key = 'patients'
            ),
            (
                SELECT min(boundary)
                FROM user_authority_boundaries b
                CROSS JOIN LATERAL (VALUES (b.starts_at), (b.ends_at)) AS boundaries(boundary)
                CROSS JOIN point
                WHERE b.facility_id = $1 AND b.user_id = $2 AND boundary > point.at
            )
            "#,
        )
        .bind(actor.facility_id)
        .bind(actor.user_id)
        .bind(required)
        .fetch_one(&mut **tx),
    )
    .await?;
    if !allowed {
        return Err(PatientContactError::AuthorityExpired.into());
    }
    if let Some(boundary) = boundary {
        proof.valid_until = proof.valid_until.min(boundary);
    }
    prescription_courses::check_authorization(tx, actor).await
}

async fn load(
    tx: &mut Tx<'_>,
    facility_id: Uuid,
    patient_id: Uuid,
) -> anyhow::Result<Option<PatientContactDetails>> {
    let row = observe_db_query(
        "patient.contact.detail",
        sqlx::query_as::<_, ContactDetailsRow>(
            r#"
            SELECT p.id AS patient_id, c.version, c.email, c.phone_number, c.address_line1,
                   c.address_line2, c.city, c.state, c.postal_code, c.country,
                   c.emergency_contact_name, c.emergency_contact_phone, c.emergency_contact_relationship
            FROM patients p
            LEFT JOIN patient_contact_details c ON c.facility_id = p.facility_id AND c.patient_id = p.id
            WHERE p.facility_id = $1 AND p.id = $2
            "#,
        )
        .bind(facility_id)
        .bind(patient_id)
        .fetch_optional(&mut **tx),
    )
    .await?;
    Ok(row.map(PatientContactDetails::from))
}

pub async fn detail(
    pool: &PgPool,
    mut actor: prescription_courses::PrescriptionActor,
    patient_id: Uuid,
) -> anyhow::Result<Option<PatientContactDetails>> {
    let mut tx = bounded_transaction(pool).await?;
    retain_authority(&mut tx, &mut actor, false).await?;

    let result = load(&mut tx, actor.facility_id, patient_id).await?;
    prescription_courses::check_authorization(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}

pub async fn update(
    pool: &PgPool,
    mut actor: prescription_courses::PrescriptionActor,
    patient_id: Uuid,
    input: UpdatePatientContactDetailsRequest,
) -> anyhow::Result<Option<PatientContactDetails>> {
    let mut tx = bounded_transaction(pool).await?;
    retain_authority(&mut tx, &mut actor, true).await?;

    // Retain the parent even before the first contact row exists. The same lock
    // serializes two first writes and a patient lifecycle change.
    let patient: Option<Uuid> = observe_db_query(
        "patient.contact.lock_patient",
        sqlx::query_scalar(
            "SELECT id FROM patients WHERE facility_id = $1 AND id = $2 FOR NO KEY UPDATE",
        )
        .bind(actor.facility_id)
        .bind(patient_id)
        .fetch_optional(&mut *tx),
    )
    .await?;
    let result = match patient {
        Some(_) => load(&mut tx, actor.facility_id, patient_id).await?,
        None => None,
    };
    prescription_courses::check_authorization(&mut tx, &actor).await?;
    let Some(mut result) = result else {
        return Ok(None);
    };
    if result.version != input.expected_version {
        return Err(PatientContactError::VersionChanged.into());
    }
    let changed_fields = input.apply(&mut result);
    if !changed_fields.is_empty() {
        let version = Uuid::new_v4();
        persist(&mut tx, actor.facility_id, version, &result).await?;
        result.version = Some(version);
        observe_db_query(
            "patient.contact.audit",
            sqlx::query(
                r#"
                INSERT INTO audit_events (
                    id, facility_id, actor_user_id, request_id, event_type,
                    resource_type, resource_id, metadata
                )
                VALUES ($1, $2, $3, $4, 'patient.contact_details.updated', 'patient', $5, $6)
                "#,
            )
            .bind(Uuid::new_v4())
            .bind(actor.facility_id)
            .bind(actor.user_id)
            .bind(&actor.request_id)
            .bind(patient_id)
            .bind(json!({ "changed_fields": changed_fields }))
            .execute(&mut *tx),
        )
        .await?;
    }
    prescription_courses::check_authorization(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(Some(result))
}

async fn persist(
    tx: &mut Tx<'_>,
    facility_id: Uuid,
    version: Uuid,
    details: &PatientContactDetails,
) -> anyhow::Result<()> {
    observe_db_query(
        "patient.contact.update",
        sqlx::query(
            r#"
            INSERT INTO patient_contact_details (
                facility_id, patient_id, version, email, phone_number, address_line1, address_line2,
                city, state, postal_code, country, emergency_contact_name, emergency_contact_phone,
                emergency_contact_relationship
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
            ON CONFLICT (patient_id) DO UPDATE SET
                version = EXCLUDED.version,
                email = EXCLUDED.email,
                phone_number = EXCLUDED.phone_number,
                address_line1 = EXCLUDED.address_line1,
                address_line2 = EXCLUDED.address_line2,
                city = EXCLUDED.city,
                state = EXCLUDED.state,
                postal_code = EXCLUDED.postal_code,
                country = EXCLUDED.country,
                emergency_contact_name = EXCLUDED.emergency_contact_name,
                emergency_contact_phone = EXCLUDED.emergency_contact_phone,
                emergency_contact_relationship = EXCLUDED.emergency_contact_relationship
            "#,
        )
        .bind(facility_id)
        .bind(details.patient_id)
        .bind(version)
        .bind(&details.email)
        .bind(&details.phone_number)
        .bind(&details.address_line1)
        .bind(&details.address_line2)
        .bind(&details.city)
        .bind(&details.state)
        .bind(&details.postal_code)
        .bind(&details.country)
        .bind(&details.emergency_contact_name)
        .bind(&details.emergency_contact_phone)
        .bind(&details.emergency_contact_relationship)
        .execute(&mut **tx),
    )
    .await?;
    Ok(())
}
