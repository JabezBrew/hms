use super::*;
use hms_domain::deployment::{FeatureKey, PermissionCode};

#[derive(FromRow)]
struct InboxRow {
    id: Uuid,
    patient_id: Uuid,
    patient_display_name: String,
    admission_case_id: Uuid,
    current_ward_id: Uuid,
    current_ward_name: String,
    admission_status: String,
    task_type: String,
    assigned_role: String,
    created_at: DateTime<Utc>,
}

pub async fn list_inbox(
    pool: &PgPool,
    mut actor: AdvisoryActor,
    assigned_role: Option<AdmissionAdvisoryRole>,
    cursor: Option<AdvisoryCaseCursor>,
    limit: i64,
) -> anyhow::Result<Vec<AdmissionAdvisoryInboxItem>> {
    let mut tx = pool.begin().await?;
    access::verify(&mut tx, &mut actor).await?;
    let mut roles = inbox_roles(&mut tx, &mut actor).await?;
    if let Some(selected) = assigned_role {
        roles.retain(|role| *role == selected);
    }
    if roles.is_empty() {
        return Err(AdvisoryError::InboxRoleDenied.into());
    }
    let roles = roles
        .into_iter()
        .map(codec::encode)
        .collect::<anyhow::Result<Vec<_>>>()?;
    let wards = access::wards(&mut tx, &actor).await?;
    let rows: Vec<InboxRow> = hms_observability::observe_db_query(
        "ward.admission_advisories.inbox",
        sqlx::query_as(
            r#"
            SELECT t.id,t.patient_id,concat_ws(' ',p.first_name,p.last_name) AS patient_display_name,
                   t.admission_case_id,c.ward_id AS current_ward_id,w.name AS current_ward_name,
                   c.status AS admission_status,t.task_type,t.assigned_role,t.created_at
            FROM admission_advisories t
            JOIN admission_cases c ON c.facility_id=t.facility_id AND c.id=t.admission_case_id
                AND c.patient_id=t.patient_id
            JOIN wards w ON w.facility_id=c.facility_id AND w.id=c.ward_id AND w.status='active'
            JOIN patients p ON p.facility_id=t.facility_id AND p.id=t.patient_id
            WHERE t.facility_id=$1 AND t.status='pending' AND t.assigned_role=ANY($2)
              AND c.status IN ('ready_for_activation','admitted','discharge_pending')
              AND p.record_status='registered' AND p.vital_status<>'deceased'
              AND ($3::uuid[] IS NULL OR c.ward_id=ANY($3))
              AND ($4::timestamptz IS NULL OR (t.created_at,t.id)<($4,$5::uuid))
              AND (EXISTS(SELECT 1 FROM patient_contexts pc WHERE pc.facility_id=$1
                    AND pc.user_id=$6 AND pc.patient_id=t.patient_id)
                OR EXISTS(SELECT 1 FROM clinical_notes n WHERE n.facility_id=$1
                    AND n.created_by_user_id=$6 AND n.patient_id=t.patient_id))
            ORDER BY t.created_at DESC,t.id DESC LIMIT $7
            FOR SHARE OF t,c,w,p NOWAIT
            "#,
        )
        .bind(actor.facility_id)
        .bind(roles)
        .bind(wards)
        .bind(cursor.as_ref().map(|value| value.created_at))
        .bind(cursor.as_ref().map(|value| value.id))
        .bind(actor.user_id)
        .bind(limit.clamp(1, 101))
        .fetch_all(&mut *tx),
    ).await?;
    retain_relationships(&mut tx, &actor, &rows).await?;
    let result = rows
        .into_iter()
        .map(|row| {
            Ok(AdmissionAdvisoryInboxItem {
                id: row.id,
                patient_id: row.patient_id,
                patient_display_name: row.patient_display_name,
                admission_case_id: row.admission_case_id,
                current_ward_id: row.current_ward_id,
                current_ward_name: row.current_ward_name,
                admission_status: codec::decode(&row.admission_status)?,
                task_type: codec::decode(&row.task_type)?,
                assigned_role: codec::decode(&row.assigned_role)?,
                created_at: row.created_at,
            })
        })
        .collect::<anyhow::Result<Vec<_>>>()?;
    access::deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}

async fn inbox_roles(
    tx: &mut Tx<'_>,
    actor: &mut AdvisoryActor,
) -> anyhow::Result<Vec<AdmissionAdvisoryRole>> {
    let (permissions, features, visibility, boundary): (Vec<String>, Vec<String>, bool, Option<DateTime<Utc>>) =
        hms_observability::observe_db_query(
            "ward.admission_advisories.inbox_roles",
            sqlx::query_as(r#"
                WITH point AS MATERIALIZED (SELECT clock_timestamp() at), effective AS (
                    SELECT permission_code FROM user_permissions WHERE user_id=$2
                    UNION SELECT permission_code FROM permission_assignments p CROSS JOIN point n
                        WHERE p.facility_id=$1 AND p.grantee_user_id=$2 AND p.scope_type='facility'
                          AND p.scope_id IS NULL AND p.status='active' AND p.starts_at<=n.at
                          AND (p.ends_at IS NULL OR p.ends_at>n.at)
                    UNION SELECT permission_code FROM delegations d CROSS JOIN point n
                        WHERE d.facility_id=$1 AND d.delegate_user_id=$2 AND d.status='active'
                          AND d.starts_at<=n.at AND (d.ends_at IS NULL OR d.ends_at>n.at)
                )
                SELECT ARRAY(SELECT permission_code FROM effective),
                       ARRAY(SELECT feature_key FROM effective_user_features WHERE user_id=$2),
                       (SELECT count(*)=2 FROM effective_user_patient_visibility WHERE user_id=$2
                           AND visibility IN ('demographics','full_clinical')),
                       (SELECT min(boundary) FROM user_authority_boundaries b
                          CROSS JOIN LATERAL (VALUES(b.starts_at),(b.ends_at)) bounds(boundary)
                          CROSS JOIN point n WHERE b.facility_id=$1 AND b.user_id=$2 AND boundary>n.at)
                "#)
                .bind(actor.facility_id).bind(actor.user_id).fetch_one(&mut **tx),
        ).await?;
    if !visibility
        || !permissions.contains(&codec::encode(PermissionCode::AdmissionManage)?)
        || !permissions.contains(&codec::encode(PermissionCode::PatientDemographicsView)?)
        || !permissions.contains(&codec::encode(PermissionCode::ClinicalDocumentationView)?)
    {
        return Err(AdvisoryError::InboxRoleDenied.into());
    }
    if let Some(boundary) = boundary {
        actor.authorization.valid_until = actor.authorization.valid_until.min(boundary);
    }
    let required = [
        FeatureKey::Patients,
        FeatureKey::Encounters,
        FeatureKey::Admissions,
    ];
    for feature in required {
        if !features.contains(&codec::encode(feature)?) {
            return Err(AdvisoryError::InboxRoleDenied.into());
        }
    }
    let mut roles = Vec::new();
    for role in AdmissionAdvisoryRole::ALL {
        let (feature, permission) = role.access();
        if !features.contains(&codec::encode(feature)?)
            || !permissions.contains(&codec::encode(permission)?)
        {
            continue;
        }
        match access::features(
            tx,
            actor.facility_id,
            actor.authorization.active_profile,
            &[feature],
        )
        .await
        {
            Ok(()) => roles.push(role),
            Err(error)
                if error.downcast_ref::<AdvisoryError>()
                    == Some(&AdvisoryError::FeatureDisabled) => {}
            Err(error) => return Err(error),
        }
    }
    Ok(roles)
}

async fn retain_relationships(
    tx: &mut Tx<'_>,
    actor: &AdvisoryActor,
    rows: &[InboxRow],
) -> anyhow::Result<()> {
    let mut patients: Vec<Uuid> = rows.iter().map(|row| row.patient_id).collect();
    patients.sort_unstable();
    patients.dedup();
    if patients.is_empty() {
        return Ok(());
    }
    // Retain one ordinary relationship per returned patient in a single query.
    // A lost relationship invalidates the page rather than shortening it after LIMIT.
    let locked: i64 = hms_observability::observe_db_query(
        "ward.admission_advisories.inbox_relationships",
        sqlx::query_scalar(
            r#"
        SELECT count(*) FROM unnest($3::uuid[]) AS requested(patient_id)
        LEFT JOIN LATERAL (
          SELECT id FROM patient_contexts pc WHERE pc.facility_id=$1 AND pc.user_id=$2
            AND pc.patient_id=requested.patient_id ORDER BY id LIMIT 1 FOR SHARE NOWAIT
        ) context ON true
        LEFT JOIN LATERAL (
          SELECT id FROM clinical_notes n WHERE context.id IS NULL AND n.facility_id=$1
            AND n.created_by_user_id=$2 AND n.patient_id=requested.patient_id
          ORDER BY id LIMIT 1 FOR SHARE NOWAIT
        ) authored ON true
        WHERE context.id IS NOT NULL OR authored.id IS NOT NULL
        "#,
        )
        .bind(actor.facility_id)
        .bind(actor.user_id)
        .bind(&patients)
        .fetch_one(&mut **tx),
    )
    .await?;
    if locked != patients.len() as i64 {
        return Err(AdvisoryError::PatientDenied.into());
    }
    Ok(())
}
