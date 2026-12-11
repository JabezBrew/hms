use chrono::{DateTime, Utc};
use hms_domain::billing::{
    CashSessionCloseEvidence, CashSessionReview, CashSessionReviewDetail,
    RecordCashSessionReviewRequest,
};
use hms_domain::deployment::{FeatureKey, PermissionCode};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::assurance::{self, BusinessFactorActor};
use crate::PgPool;

#[derive(Debug)]
pub enum CashReviewError {
    NotFound,
    InvalidClose,
    CloseChanged,
    AlreadyReviewed,
    RequestConflict,
    InvalidInput,
}

impl std::fmt::Display for CashReviewError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::NotFound => "cash session or review not found",
            Self::InvalidClose => "cash session has no complete closed balance",
            Self::CloseChanged => "cash session close evidence changed",
            Self::AlreadyReviewed => "cash session has already been reviewed",
            Self::RequestConflict => "review request was already used",
            Self::InvalidInput => "invalid review input",
        })
    }
}

impl std::error::Error for CashReviewError {}

#[derive(FromRow)]
struct CloseRow {
    status: String,
    closed_at: Option<DateTime<Utc>>,
    counted_cash_minor: Option<i64>,
    variance_minor: Option<i64>,
    currency: String,
}

#[derive(FromRow)]
struct ReviewRow {
    request_id: Uuid,
    reviewed_by_user_id: Uuid,
    reviewed_at: DateTime<Utc>,
    notes: Option<String>,
    closed_at: DateTime<Utc>,
    counted_cash_minor: i64,
    variance_minor: i64,
    currency: String,
}

impl TryFrom<ReviewRow> for CashSessionReview {
    type Error = CashReviewError;

    fn try_from(row: ReviewRow) -> Result<Self, Self::Error> {
        Ok(Self {
            reviewed_by_user_id: row.reviewed_by_user_id,
            reviewed_at: row.reviewed_at,
            notes: row.notes,
            close: close_evidence(
                row.closed_at,
                row.counted_cash_minor,
                row.variance_minor,
                row.currency,
            )?,
        })
    }
}

fn close_evidence(
    closed_at: DateTime<Utc>,
    counted_cash_minor: i64,
    variance_minor: i64,
    currency: String,
) -> Result<CashSessionCloseEvidence, CashReviewError> {
    let expected_cash_minor = counted_cash_minor
        .checked_sub(variance_minor)
        .filter(|_| counted_cash_minor >= 0)
        .ok_or(CashReviewError::InvalidClose)?;
    Ok(CashSessionCloseEvidence {
        closed_at,
        counted_cash_minor,
        variance_minor,
        expected_cash_minor,
        currency,
    })
}

const CLOSE_QUERY: &str = "SELECT session.status, session.closed_at, session.counted_cash_minor,
    session.variance_minor, session.currency FROM cash_sessions AS session
    JOIN cash_drawers AS drawer ON drawer.id = session.drawer_id AND drawer.facility_id = session.facility_id
    WHERE session.facility_id = $1 AND session.id = $2";

async fn close_for_review(
    tx: &mut Transaction<'_, Postgres>,
    facility: Uuid,
    session: Uuid,
    record: bool,
) -> anyhow::Result<CashSessionCloseEvidence> {
    let lock = if record {
        "FOR NO KEY UPDATE OF session"
    } else {
        "FOR SHARE OF session"
    };
    let query = format!("{CLOSE_QUERY} {lock}");
    let value = sqlx::query_as::<_, CloseRow>(&query)
        .bind(facility)
        .bind(session)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or(CashReviewError::NotFound)?;
    let CloseRow {
        status,
        closed_at: Some(closed_at),
        counted_cash_minor: Some(counted),
        variance_minor: Some(variance),
        currency,
    } = value
    else {
        return Err(CashReviewError::InvalidClose.into());
    };
    if status != "closed" {
        return Err(CashReviewError::InvalidClose.into());
    }
    Ok(close_evidence(closed_at, counted, variance, currency)?)
}

const REVIEW_COLUMNS: &str = "request_id, reviewed_by_user_id, reviewed_at, notes,
    closed_at, counted_cash_minor, variance_minor, currency";

async fn load_review(
    tx: &mut Transaction<'_, Postgres>,
    facility: Uuid,
    session: Uuid,
    actor: Uuid,
    request: Option<Uuid>,
) -> anyhow::Result<Option<ReviewRow>> {
    let query = format!(
        "SELECT {REVIEW_COLUMNS} FROM cash_session_reviews
        WHERE facility_id = $1 AND cash_session_id = $2
        AND ($3::uuid IS NULL OR (request_id = $3 AND reviewed_by_user_id = $4))"
    );
    Ok(sqlx::query_as(&query)
        .bind(facility)
        .bind(session)
        .bind(request)
        .bind(actor)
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

pub async fn get(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    session: Uuid,
    request: Option<Uuid>,
) -> anyhow::Result<CashSessionReviewDetail> {
    let mut tx = pool.begin().await?;
    let end = authorize(&mut tx, &mut actor).await?;
    let facility = actor.identity.facility_id;
    let close = close_for_review(&mut tx, facility, session, false).await?;
    let review = load_review(&mut tx, facility, session, actor.identity.user_id, request)
        .await?
        .map(CashSessionReview::try_from)
        .transpose()?;
    if request.is_some() && review.is_none() {
        return Err(CashReviewError::NotFound.into());
    }
    let detail = CashSessionReviewDetail {
        cash_session_id: session,
        close,
        review,
    };
    assurance::check_privileged_deadline_tx(&mut tx, end).await?;
    tx.commit().await?;
    Ok(detail)
}

pub async fn record(
    pool: &PgPool,
    mut actor: BusinessFactorActor,
    session: Uuid,
    request: RecordCashSessionReviewRequest,
) -> anyhow::Result<CashSessionReviewDetail> {
    let notes = request
        .notes
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty());
    if request.client_request_id.is_nil()
        || notes.is_some_and(|text| {
            text.len() > 1000
                || text
                    .chars()
                    .any(|char| char.is_control() && char != '\n' && char != '\t')
        })
    {
        return Err(CashReviewError::InvalidInput.into());
    }
    let mut tx = pool.begin().await?;
    let end = authorize(&mut tx, &mut actor).await?;
    let facility = actor.identity.facility_id;
    let user = actor.identity.user_id;
    let close = close_for_review(&mut tx, facility, session, true).await?;

    let review = if let Some(existing) = load_review(&mut tx, facility, session, user, None).await?
    {
        if existing.reviewed_by_user_id != user || existing.request_id != request.client_request_id
        {
            return Err(CashReviewError::AlreadyReviewed.into());
        }
        if existing.closed_at != request.expected_closed_at || existing.notes.as_deref() != notes {
            return Err(CashReviewError::RequestConflict.into());
        }
        CashSessionReview::try_from(existing)?
    } else {
        if close.closed_at != request.expected_closed_at {
            return Err(CashReviewError::CloseChanged.into());
        }
        let query = format!("INSERT INTO cash_session_reviews (facility_id, cash_session_id,
            reviewed_by_user_id, request_id, notes, closed_at, counted_cash_minor, variance_minor, currency)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING {REVIEW_COLUMNS}");
        let row: ReviewRow = sqlx::query_as(&query)
            .bind(facility)
            .bind(session)
            .bind(user)
            .bind(request.client_request_id)
            .bind(notes)
            .bind(close.closed_at)
            .bind(close.counted_cash_minor)
            .bind(close.variance_minor)
            .bind(&close.currency)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(CashReviewError::RequestConflict)?;
        sqlx::query("INSERT INTO audit_events (id, facility_id, actor_user_id, request_id,
                event_type, resource_type, resource_id, metadata) VALUES
                (gen_random_uuid(), $1, $2, $3, 'billing.cash_session.reviewed', 'cash_session', $4, '{}'::jsonb)")
            .bind(facility).bind(user).bind(&actor.identity.request_id).bind(session)
            .execute(&mut *tx).await?;
        CashSessionReview::try_from(row)?
    };

    let detail = CashSessionReviewDetail {
        cash_session_id: session,
        close,
        review: Some(review),
    };
    assurance::check_privileged_deadline_tx(&mut tx, end).await?;
    tx.commit().await?;
    Ok(detail)
}
