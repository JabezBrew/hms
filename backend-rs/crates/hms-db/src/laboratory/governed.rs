//! Current clinical catalog reads and protected order publication.
use super::*;
use crate::care::lifecycle::{self, CareActor};
use hms_domain::care::VisitStatus;
use hms_domain::deployment::{FeatureKey, PermissionCode};
use hms_domain::laboratory::{
    LabOrderDetail, LabOrderPanelSelection, LabOrderSelectedPanel, LabPatientContext,
};
use serde::Deserialize;
use sqlx::Transaction;

fn purpose(actor: &CareActor) -> anyhow::Result<()> {
    lifecycle::purpose(
        actor,
        PermissionCode::LaboratoryOrderManage,
        FeatureKey::Laboratory,
    )
}
pub(super) async fn begin<'a>(
    pool: &'a PgPool,
    actor: &mut CareActor,
) -> anyhow::Result<Transaction<'a, Postgres>> {
    purpose(actor)?;
    let mut tx = pool.begin().await?;
    hms_observability::observe_db_query(
        "laboratory.clinical.timeout",
        crate::laboratory_catalog::budget(&mut tx),
    )
    .await?;
    lifecycle::authority_tx(&mut tx, actor).await?;
    Ok(tx)
}

pub async fn list_test_catalog_page_authorized(
    pool: &PgPool,
    mut actor: CareActor,
    cursor: Option<LabCursor>,
    limit: i64,
    filters: LabCatalogFilters,
) -> anyhow::Result<Vec<LabTestCatalogItem>> {
    let mut tx = begin(pool, &mut actor).await?;
    let mut query = QueryBuilder::<Postgres>::new("SELECT id,code,name,category,specimen_type,result_unit,is_active,is_system_default,is_facility_modified,created_at FROM lab_tests WHERE facility_id=");
    query.push_bind(actor.identity.facility_id);
    push_catalog_filters(&mut query, "lab_tests", &filters, true);
    apply_cursor(&mut query, "lab_tests.created_at", "lab_tests.id", cursor);
    query
        .push(" ORDER BY created_at DESC,id DESC LIMIT ")
        .push_bind(limit);
    let rows = hms_observability::observe_db_query(
        "laboratory.clinical_catalog.tests",
        query.build_query_as::<TestRow>().fetch_all(&mut *tx),
    )
    .await?;
    let result = rows.into_iter().map(test_from_row).collect();
    lifecycle::deadline_tx(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}
pub async fn get_test_catalog_item_authorized(
    pool: &PgPool,
    mut actor: CareActor,
    id: Uuid,
) -> anyhow::Result<Option<LabTestCatalogItem>> {
    let mut tx = begin(pool, &mut actor).await?;
    let row = hms_observability::observe_db_query("laboratory.clinical_catalog.test",
        sqlx::query_as::<_, TestRow>("SELECT id,code,name,category,specimen_type,result_unit,is_active,is_system_default,is_facility_modified,created_at FROM lab_tests WHERE facility_id=$1 AND id=$2 AND is_active")
            .bind(actor.identity.facility_id).bind(id).fetch_optional(&mut *tx)).await?;
    let result = row.map(test_from_row);
    lifecycle::deadline_tx(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}
pub async fn list_panels_page_authorized(
    pool: &PgPool,
    mut actor: CareActor,
    cursor: Option<LabCursor>,
    limit: i64,
    filters: LabCatalogFilters,
) -> anyhow::Result<Vec<LabPanelListItem>> {
    let mut tx = begin(pool, &mut actor).await?;
    let mut query = QueryBuilder::<Postgres>::new("SELECT lab_panels.id,lab_panels.code,lab_panels.name,lab_panels.is_active,lab_panels.is_system_default,lab_panels.is_facility_modified,(SELECT count(*) FROM lab_panel_tests WHERE panel_id=lab_panels.id)::bigint test_count,lab_panels.created_at FROM lab_panels WHERE facility_id=");
    query.push_bind(actor.identity.facility_id);
    push_catalog_filters(&mut query, "lab_panels", &filters, false);
    apply_cursor(&mut query, "lab_panels.created_at", "lab_panels.id", cursor);
    query
        .push(" ORDER BY lab_panels.created_at DESC,lab_panels.id DESC LIMIT ")
        .push_bind(limit);
    let rows = hms_observability::observe_db_query(
        "laboratory.clinical_catalog.panels",
        query.build_query_as::<PanelRow>().fetch_all(&mut *tx),
    )
    .await?;
    let result = rows.into_iter().map(panel_from_row).collect();
    lifecycle::deadline_tx(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}
pub async fn get_panel_authorized(
    pool: &PgPool,
    mut actor: CareActor,
    id: Uuid,
) -> anyhow::Result<Option<LabPanelListItem>> {
    let mut tx = begin(pool, &mut actor).await?;
    let row = hms_observability::observe_db_query("laboratory.clinical_catalog.panel",
        sqlx::query_as::<_, PanelRow>("SELECT r.id,r.code,r.name,r.is_active,r.is_system_default,r.is_facility_modified,(SELECT count(*) FROM lab_panel_tests WHERE panel_id=r.id)::bigint test_count,r.created_at FROM lab_panels r WHERE r.facility_id=$1 AND r.id=$2 AND r.is_active")
            .bind(actor.identity.facility_id).bind(id).fetch_optional(&mut *tx)).await?;
    let result = row.map(panel_from_row);
    lifecycle::deadline_tx(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}

pub async fn create_order_authorized(
    pool: &PgPool,
    actor: CareActor,
    order: NewLabOrder,
) -> anyhow::Result<LabOrderListItem> {
    create_order_with_notes_authorized(pool, actor, order, None).await
}

pub async fn create_order_with_notes_authorized(
    pool: &PgPool,
    mut actor: CareActor,
    mut order: NewLabOrder,
    clinical_notes: Option<&str>,
) -> anyhow::Result<LabOrderListItem> {
    if actor.identity.facility_id != order.facility_id
        || actor.identity.user_id != order.actor_user_id
    {
        return Err(lifecycle::CareLifecycleError::Unavailable.into());
    }
    let mut tx = begin(pool, &mut actor).await?;
    lifecycle::local_patient_tx(&mut tx, order.facility_id, order.patient_id).await?;
    if let Some(encounter) = order.encounter_id {
        let context = lifecycle::lock_encounter_context_tx(
            &mut tx,
            order.facility_id,
            order.patient_id,
            encounter,
            order.visit_id,
            true,
        )
        .await?;
        if context.status != "in_progress"
            || order
                .visit_id
                .zip(context.visit_id)
                .is_some_and(|(a, b)| a != b)
        {
            return Err(lifecycle::CareLifecycleError::ContextChanged.into());
        }
        order.visit_id = order.visit_id.or(context.visit_id);
    }
    if let Some(visit) = order.visit_id {
        let context =
            lifecycle::lock_visit_tx(&mut tx, order.facility_id, order.patient_id, visit, true)
                .await?;
        if matches!(
            context.status,
            VisitStatus::CheckedOut | VisitStatus::Cancelled | VisitStatus::NoShow
        ) {
            return Err(lifecycle::CareLifecycleError::VisitUnavailable.into());
        }
    }
    let result = insert_order_tx(&mut tx, order, clinical_notes).await?;
    lifecycle::deadline_tx(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}

#[derive(Deserialize)]
struct OrderedPanelSnapshot {
    test_ids: Vec<Uuid>,
    panels: Vec<LabOrderSelectedPanel>,
}

#[derive(FromRow)]
struct OrderClinicalDetail {
    clinical_notes: Option<String>,
    selected_panels: Option<Json<OrderedPanelSnapshot>>,
    patient_context: Json<LabPatientContext>,
}

pub async fn get_order_detail_authorized(
    pool: &PgPool,
    mut actor: CareActor,
    order_id: Uuid,
    patient_id: Uuid,
) -> anyhow::Result<Option<LabOrderDetail>> {
    if actor.feature != FeatureKey::Laboratory
        || !matches!(
            actor.permission,
            PermissionCode::LaboratoryOrderManage | PermissionCode::LaboratoryResultVerify
        )
    {
        return Err(lifecycle::CareLifecycleError::Unavailable.into());
    }
    let mut tx = pool.begin().await?;
    crate::laboratory_catalog::budget(&mut tx).await?;
    lifecycle::authority_tx(&mut tx, &mut actor).await?;
    let facility = actor.identity.facility_id;
    let viewer = actor.identity.user_id;
    // Direct grants retain their own row lock. The authority check above
    // holds the user's lock and bounds this transaction by assignment expiry.
    let visibility: Option<String> = hms_observability::observe_db_query(
        "laboratory.order.clinical_visibility",
        sqlx::query_scalar(
            "SELECT COALESCE(
                (SELECT visibility FROM user_patient_visibility
                 WHERE user_id=$1 AND visibility IN ('laboratory', 'full_clinical')
                 ORDER BY visibility LIMIT 1 FOR SHARE NOWAIT),
                (SELECT patient_visibility FROM active_staff_service_assignments
                 WHERE user_id=$1 AND patient_visibility='full_clinical' LIMIT 1)
            )",
        )
        .bind(viewer)
        .fetch_one(&mut *tx),
    )
    .await?;
    if visibility.is_none() {
        return Err(lifecycle::CareLifecycleError::Unavailable.into());
    }
    // Project only what the lab needs for this order. Restrict previous results
    // to the same patient, a valid original specimen and both exact test links.
    let row: Option<OrderClinicalDetail> =
        hms_observability::observe_db_query(
            "laboratory.order.clinical_detail",
            sqlx::query_as(
                r#"
            SELECT o.clinical_notes, o.selected_panels,
                   jsonb_build_object(
                       'patient_name', concat_ws(' ',p.first_name,p.last_name),
                       'date_of_birth', p.date_of_birth,
                       'sex', p.sex,
                       'ward_name', w.name,
                       'bed_number', b.bed_code,
                       'clinic_name', c.name,
                       'ordering_clinician', u.display_name,
                       'prior_results', COALESCE((
                           SELECT jsonb_agg(prior ORDER BY prior.test_id)
                           FROM (
                               SELECT DISTINCT ON (r.test_id)
                                      r.test_id, r.value, r.unit, r.verified_at
                               FROM lab_results r
                               JOIN lab_tests t ON t.id=r.test_id AND t.facility_id=r.facility_id
                               JOIN lab_order_tests requested
                                 ON requested.order_id=o.id AND requested.test_id=r.test_id
                               JOIN lab_orders original
                                 ON original.id=r.order_id AND original.facility_id=r.facility_id
                                AND original.patient_id=r.patient_id AND original.status<>'cancelled'
                               JOIN lab_order_tests ordered
                                 ON ordered.order_id=original.id AND ordered.test_id=r.test_id
                               JOIN lab_specimens s
                                 ON s.id=r.specimen_id AND s.order_id=r.order_id
                                AND s.facility_id=r.facility_id AND s.patient_id=r.patient_id
                                AND s.status='received'
                               WHERE r.facility_id=o.facility_id AND r.patient_id=o.patient_id
                                 AND r.order_id<>o.id AND r.status='verified'
                                 AND r.verified_at<o.ordered_at
                               ORDER BY r.test_id, r.verified_at DESC, r.id DESC
                           ) prior
                       ), '[]'::jsonb)
                   ) AS patient_context
            FROM lab_orders o
            JOIN patients p ON p.id=o.patient_id AND p.facility_id=o.facility_id
            LEFT JOIN users u ON u.id=o.ordered_by_user_id AND u.facility_id=o.facility_id
            LEFT JOIN admission_cases a ON a.facility_id=o.facility_id AND a.patient_id=o.patient_id
                                      AND a.status IN ('admitted','discharge_pending')
            LEFT JOIN wards w ON w.id=a.ward_id AND w.facility_id=o.facility_id
            LEFT JOIN beds b ON b.id=a.bed_id AND b.ward_id=w.id AND b.facility_id=o.facility_id
            LEFT JOIN visits v ON v.id=o.visit_id AND v.facility_id=o.facility_id
                              AND v.patient_id=o.patient_id AND a.id IS NULL
            LEFT JOIN clinics c ON c.id=v.clinic_id AND c.facility_id=o.facility_id
            WHERE o.facility_id=$1 AND o.id=$2 AND o.patient_id=$3
            FOR SHARE OF o, p
            "#,
            )
            .bind(facility)
            .bind(order_id)
            .bind(patient_id)
            .fetch_optional(&mut *tx),
        )
        .await?;
    let result = match row {
        None => None,
        Some(detail) => fetch_order_by_id(&mut *tx, facility, order_id, Some(viewer))
            .await?
            .map(|order| LabOrderDetail {
                order,
                clinical_notes: detail.clinical_notes,
                patient_context: Some(detail.patient_context.0),
                selected_panels: Some(match detail.selected_panels {
                    None => LabOrderPanelSelection::LegacyUnknown,
                    Some(Json(snapshot)) => LabOrderPanelSelection::Captured {
                        test_ids: snapshot.test_ids,
                        panels: snapshot.panels,
                    },
                }),
            }),
    };
    lifecycle::deadline_tx(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}
