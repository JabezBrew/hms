use chrono::{DateTime, NaiveDate, Utc};
use hms_domain::billing::{
    PublishServicePriceVersionRequest, ServicePriceBaseline, ServicePriceVersion,
    ServicePriceVersionReceipt,
};
use hms_domain::deployment::{FeatureKey, PermissionCode};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use super::BillingCursor;
use crate::auth::assurance::{self, BusinessFactorActor};
use crate::PgPool;

#[derive(Debug)]
pub enum PriceVersionError {
    Missing,
    Invalid,
    BaselineChanged,
    DateElapsed,
    Overlap,
    RequestConflict,
    QuoteChanged,
}

impl std::fmt::Display for PriceVersionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Missing => "service price record is unavailable",
            Self::Invalid => "invalid service price version",
            Self::BaselineChanged => "reviewed service price baseline changed",
            Self::DateElapsed => "service price start date has elapsed",
            Self::Overlap => "service price periods overlap",
            Self::RequestConflict => "request reference was used for a different price version",
            Self::QuoteChanged => "selected service price is no longer current",
        })
    }
}
impl std::error::Error for PriceVersionError {}

#[derive(FromRow)]
struct VersionRow {
    id: Uuid,
    service_id: Uuid,
    baseline_price_id: Uuid,
    published_by_user_id: Uuid,
    client_request_id: Uuid,
    amount_minor: i64,
    currency: String,
    effective_from: NaiveDate,
    effective_until: NaiveDate,
    review_reason: String,
    created_at: DateTime<Utc>,
}

impl VersionRow {
    fn version(&self) -> ServicePriceVersion {
        ServicePriceVersion {
            id: self.id,
            baseline_price_id: self.baseline_price_id,
            amount_minor: self.amount_minor,
            currency: self.currency.clone(),
            effective_from: self.effective_from,
            effective_until: self.effective_until,
            published_at: self.created_at,
        }
    }

    fn receipt(self) -> ServicePriceVersionReceipt {
        ServicePriceVersionReceipt {
            version: self.version(),
            service_id: self.service_id,
            client_request_id: self.client_request_id,
            published_by_user_id: self.published_by_user_id,
            reason: self.review_reason,
        }
    }
}

const VERSION_COLUMNS: &str = "id, service_id, baseline_price_id, published_by_user_id,
    client_request_id, amount_minor, currency, effective_from, effective_until, review_reason, created_at";

pub async fn baseline(
    pool: &PgPool,
    facility: Uuid,
    service: Uuid,
) -> anyhow::Result<ServicePriceBaseline> {
    let (id, service_name, amount_minor, currency, utc_day) = sqlx::query_as::<_, (Uuid, String, i64, String, NaiveDate)>(
        "SELECT price.id, catalog.name, price.amount_minor, price.currency, (clock_timestamp() AT TIME ZONE 'UTC')::date
         FROM service_catalog catalog JOIN service_prices price ON price.facility_id = catalog.facility_id
             AND price.service_id = catalog.id
         WHERE catalog.facility_id = $1 AND catalog.id = $2 AND catalog.active
             AND price.active AND price.currency = 'GHS' AND price.effective_from IS NULL",
    ).bind(facility).bind(service).fetch_optional(pool).await?.ok_or(PriceVersionError::Missing)?;
    Ok(ServicePriceBaseline {
        id,
        service_name,
        amount_minor,
        currency,
        utc_day,
    })
}

pub async fn history(
    pool: &PgPool,
    facility: Uuid,
    service: Uuid,
    cursor: Option<BillingCursor>,
    limit: i64,
) -> anyhow::Result<Vec<ServicePriceVersion>> {
    let bounds = cursor.map(|cursor| (cursor.occurred_at, cursor.id)).unzip();
    let query = format!(
        "SELECT {VERSION_COLUMNS} FROM service_prices WHERE facility_id = $1 AND service_id = $2
        AND effective_from IS NOT NULL AND ($3::timestamptz IS NULL OR (created_at,id) < ($3,$4))
        ORDER BY created_at DESC, id DESC LIMIT $5"
    );
    let rows = sqlx::query_as::<_, VersionRow>(&query)
        .bind(facility)
        .bind(service)
        .bind(bounds.0)
        .bind(bounds.1)
        .bind(limit)
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().map(|row| row.version()).collect())
}

async fn original(
    tx: &mut Transaction<'_, Postgres>,
    actor: &BusinessFactorActor,
    request: Uuid,
) -> anyhow::Result<Option<VersionRow>> {
    let query = format!("SELECT {VERSION_COLUMNS} FROM service_prices WHERE facility_id = $1 AND published_by_user_id = $2
        AND client_request_id = $3 AND effective_from IS NOT NULL");
    Ok(sqlx::query_as(&query)
        .bind(actor.identity.facility_id)
        .bind(actor.identity.user_id)
        .bind(request)
        .fetch_optional(&mut **tx)
        .await?)
}

async fn authorize(
    tx: &mut Transaction<'_, Postgres>,
    actor: &mut BusinessFactorActor,
) -> anyhow::Result<assurance::PrivilegedDeadline> {
    let facility = actor.identity.facility_id;
    let user = actor.identity.user_id;
    assurance::require_family_business_tx(
        tx,
        actor,
        facility,
        user,
        PermissionCode::BillingManage,
        FeatureKey::Billing,
    )
    .await
}

pub async fn receipt(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    service: Uuid,
    request: Uuid,
) -> anyhow::Result<ServicePriceVersionReceipt> {
    let mut tx = pool.begin().await?;
    let end = authorize(&mut tx, &mut actor).await?;
    let receipt = original(&mut tx, &actor, request)
        .await?
        .filter(|row| row.service_id == service)
        .ok_or(PriceVersionError::Missing)?
        .receipt();
    assurance::check_privileged_deadline_tx(&mut tx, end).await?;
    tx.commit().await?;
    Ok(receipt)
}

async fn require_current_date(
    tx: &mut Transaction<'_, Postgres>,
    from: NaiveDate,
) -> anyhow::Result<()> {
    let valid: bool =
        sqlx::query_scalar("SELECT $1 >= (clock_timestamp() AT TIME ZONE 'UTC')::date")
            .bind(from)
            .fetch_one(&mut **tx)
            .await?;
    if !valid {
        return Err(PriceVersionError::DateElapsed.into());
    }
    Ok(())
}

pub async fn publish(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    service: Uuid,
    request: PublishServicePriceVersionRequest,
) -> anyhow::Result<ServicePriceVersionReceipt> {
    let days = request
        .effective_until
        .signed_duration_since(request.effective_from)
        .num_days();
    let reason = request.reason.trim();
    if request.client_request_id.is_nil()
        || !(1..=366).contains(&days)
        || !(0..=99_999_999_999).contains(&request.amount_minor)
        || reason.is_empty()
        || reason.len() > 500
        || reason.chars().any(char::is_control)
    {
        return Err(PriceVersionError::Invalid.into());
    }
    let mut tx = pool.begin().await?;
    let end = authorize(&mut tx, &mut actor).await?;
    let facility = actor.identity.facility_id;
    let user = actor.identity.user_id;
    if let Some(existing) = original(&mut tx, &actor, request.client_request_id).await? {
        if existing.service_id != service
            || existing.baseline_price_id != request.baseline_price_id
            || existing.amount_minor != request.amount_minor
            || existing.effective_from != request.effective_from
            || existing.effective_until != request.effective_until
            || existing.review_reason != reason
        {
            return Err(PriceVersionError::RequestConflict.into());
        }
        assurance::check_privileged_deadline_tx(&mut tx, end).await?;
        tx.commit().await?;
        return Ok(existing.receipt());
    }
    let catalog = sqlx::query_scalar::<_, Uuid>("SELECT id FROM service_catalog WHERE facility_id = $1 AND id = $2 AND active FOR NO KEY UPDATE")
        .bind(facility).bind(service).fetch_optional(&mut *tx).await?;
    if catalog.is_none() {
        return Err(PriceVersionError::BaselineChanged.into());
    }
    require_current_date(&mut tx, request.effective_from).await?;
    let base = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM service_prices WHERE facility_id = $1 AND service_id = $2
        AND id = $3 AND currency = 'GHS' AND effective_from IS NULL AND active FOR SHARE",
    )
    .bind(facility)
    .bind(service)
    .bind(request.baseline_price_id)
    .fetch_optional(&mut *tx)
    .await?;
    if base.is_none() {
        return Err(PriceVersionError::BaselineChanged.into());
    }
    let query = format!("INSERT INTO service_prices (id, facility_id, service_id, amount_minor, currency,
        baseline_price_id, published_by_user_id, client_request_id, effective_from, effective_until, review_reason, created_at)
        VALUES (gen_random_uuid(),$1,$2,$3,'GHS',$4,$5,$6,$7,$8,$9,clock_timestamp()) RETURNING {VERSION_COLUMNS}");
    let row: VersionRow = sqlx::query_as(&query)
        .bind(facility)
        .bind(service)
        .bind(request.amount_minor)
        .bind(request.baseline_price_id)
        .bind(user)
        .bind(request.client_request_id)
        .bind(request.effective_from)
        .bind(request.effective_until)
        .bind(reason)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| {
            match error
                .as_database_error()
                .and_then(|error| error.constraint())
            {
                Some("service_prices_nonoverlapping_versions") => {
                    anyhow::Error::from(PriceVersionError::Overlap)
                }
                Some("service_prices_original_actor_request_key") => {
                    anyhow::Error::from(PriceVersionError::RequestConflict)
                }
                _ => error.into(),
            }
        })?;
    sqlx::query("INSERT INTO audit_events(id,facility_id,actor_user_id,request_id,event_type,resource_type,resource_id,metadata)
        VALUES(gen_random_uuid(),$1,$2,$3,'billing.service_price.published','service_price',$4,'{}'::jsonb)")
        .bind(facility).bind(user).bind(&actor.identity.request_id).bind(row.id).execute(&mut *tx).await?;
    require_current_date(&mut tx, request.effective_from).await?;
    assurance::check_privileged_deadline_tx(&mut tx, end).await?;
    tx.commit().await.map_err(|error| {
        if error
            .as_database_error()
            .and_then(|error| error.constraint())
            == Some("service_price_version_publication_day")
        {
            anyhow::Error::from(PriceVersionError::DateElapsed)
        } else {
            error.into()
        }
    })?;
    Ok(row.receipt())
}
