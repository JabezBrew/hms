use chrono::{DateTime, Utc};
use hms_domain::referrals::{ReferralDestinationKind, ReferralDestinationOption};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::{codec, PgPool};

pub(super) const PARTICULAR_DESTINATION: &str =
    "referrals.destination_user_id IS NOT NULL OR referrals.destination_unit_id IS NOT NULL";
pub(super) const RECEIVER: &str = "referral_destination_reviewer(referrals.facility_id, ";

const OPTIONS: &str = r#"
    SELECT id, label FROM (
        SELECT u.id, u.display_name AS label FROM users u
        JOIN staff_profiles s ON (s.facility_id, s.user_id) = (u.facility_id, u.id)
        JOIN practitioner_profiles p ON (p.facility_id, p.staff_id) = (s.facility_id, s.id)
        WHERE $2 = 'clinician' AND u.facility_id = $1 AND u.is_active
          AND EXISTS (SELECT 1 FROM effective_user_features f WHERE f.user_id = u.id AND f.feature_key = 'referrals')
          AND (EXISTS (SELECT 1 FROM user_permissions g WHERE g.user_id = u.id AND g.permission_code = 'referral.manage')
            OR EXISTS (SELECT 1 FROM permission_assignments g WHERE (g.facility_id, g.grantee_user_id) = (u.facility_id, u.id)
                AND g.scope_type = 'facility' AND g.scope_id IS NULL AND g.permission_code = 'referral.manage'
                AND g.status = 'active' AND g.starts_at <= statement_timestamp()
                AND (g.ends_at IS NULL OR g.ends_at > statement_timestamp())))
        UNION ALL
        SELECT id, name FROM organization_units WHERE facility_id = $1 AND is_active
          AND $2 IN ('department', 'service') AND unit_type = $2
    ) options
    WHERE ($3::text IS NULL OR strpos(lower(label), lower($3)) > 0)
      AND ($4::uuid IS NULL OR id = $4)
    ORDER BY label, id LIMIT 25
"#;

pub async fn options(
    pool: &PgPool,
    facility: Uuid,
    kind: ReferralDestinationKind,
    search: &str,
) -> anyhow::Result<Vec<ReferralDestinationOption>> {
    let rows = sqlx::query_as::<_, (Uuid, String)>(OPTIONS)
        .bind(facility)
        .bind(codec::encode(kind)?)
        .bind(search)
        .bind(None::<Uuid>)
        .fetch_all(pool)
        .await?;
    Ok(rows
        .into_iter()
        .map(|(id, label)| ReferralDestinationOption { id, label })
        .collect())
}

pub(super) async fn label(
    tx: &mut Transaction<'_, Postgres>,
    facility: Uuid,
    kind: ReferralDestinationKind,
    id: Uuid,
) -> anyhow::Result<Option<String>> {
    let row = sqlx::query_as::<_, (Uuid, String)>(OPTIONS)
        .bind(facility)
        .bind(codec::encode(kind)?)
        .bind(None::<String>)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?;
    Ok(row.map(|(_, label)| label))
}

pub async fn may_view<'e>(
    executor: impl sqlx::PgExecutor<'e>,
    facility: Uuid,
    id: Uuid,
    user: Uuid,
) -> anyhow::Result<bool> {
    Ok(sqlx::query_scalar(r#"
        SELECT EXISTS (SELECT 1 FROM referrals r WHERE r.facility_id = $1 AND r.id = $2
          AND ((r.destination_user_id IS NULL AND r.destination_unit_id IS NULL)
              OR r.created_by_user_id = $3 OR r.accepted_by_user_id = $3
              OR referral_destination_reviewer(r.facility_id, $3, r.destination_user_id, r.destination_unit_id)))
    "#).bind(facility).bind(id).bind(user).fetch_one(executor).await?)
}

pub(super) async fn receive_until(
    tx: &mut Transaction<'_, Postgres>,
    facility: Uuid,
    id: Uuid,
    user: Uuid,
) -> anyhow::Result<Option<Option<DateTime<Utc>>>> {
    let row: (Option<Uuid>, Option<Uuid>) = sqlx::query_as("SELECT destination_user_id, destination_unit_id FROM referrals WHERE facility_id = $1 AND id = $2")
        .bind(facility).bind(id).fetch_one(&mut **tx).await?;
    if let Some(named) = row.0 {
        return Ok((named == user).then_some(None));
    }
    let Some(unit) = row.1 else {
        return Ok(Some(None));
    };
    let explicit: Option<Option<DateTime<Utc>>> = sqlx::query_scalar(r#"
        SELECT g.ends_at FROM organization_units u JOIN permission_assignments g
            ON (g.facility_id, g.scope_id) = (u.facility_id, u.id)
        WHERE (u.facility_id, u.id) = ($1, $2) AND u.is_active AND u.unit_type IN ('department', 'service')
          AND g.grantee_user_id = $3 AND g.scope_type = 'organization_unit' AND g.permission_code = 'referral.manage'
          AND g.status = 'active' AND g.starts_at <= clock_timestamp() AND (g.ends_at IS NULL OR g.ends_at > clock_timestamp())
        FOR SHARE OF g, u
    "#).bind(facility).bind(unit).bind(user).fetch_optional(&mut **tx).await?;
    if explicit.is_some() {
        return Ok(explicit);
    }
    Ok(sqlx::query_scalar(r#"
        SELECT a.ends_at FROM organization_units u
        JOIN positions p ON (p.facility_id, p.org_unit_id) = (u.facility_id, u.id)
        JOIN position_templates t ON (t.facility_id, t.id) = (p.facility_id, p.template_id)
        JOIN authority_appointments a ON (a.facility_id, a.position_id) = (p.facility_id, p.id)
        WHERE (u.facility_id, u.id) = ($1, $2) AND u.is_active AND u.unit_type IN ('department', 'service')
          AND p.status = 'active' AND 'referral.manage' = ANY(t.permission_codes)
          AND a.user_id = $3 AND a.status = 'active' AND a.starts_at <= clock_timestamp()
          AND (a.ends_at IS NULL OR a.ends_at > clock_timestamp())
        ORDER BY a.ends_at DESC NULLS FIRST, a.id LIMIT 1 FOR SHARE OF u, p, t, a
    "#).bind(facility).bind(unit).bind(user).fetch_optional(&mut **tx).await?)
}
