//! Rule projections share the visible page's PostgreSQL statement snapshot.
//! Internal entrant UUIDs never leave SQL; no per-row follow-up query is used.
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

pub(super) fn start(viewer: Option<Uuid>) -> QueryBuilder<'static, Postgres> {
    let mut query = QueryBuilder::new("WITH verification_viewer AS (SELECT ");
    query.push_bind(viewer.filter(|id| !id.is_nil()));
    query.push("::uuid AS id), visible_rows AS MATERIALIZED (");
    query
}

// Only the fixed two caller fragments below select target identities. There is
// no client SQL or client-selected viewer; API services supply RequestContext.
fn rules(query: &mut QueryBuilder<'static, Postgres>, targets: &'static str) {
    query.push("), verification_targets AS MATERIALIZED (");
    query.push(targets);
    query.push(
        r#"
    ), verification_parents AS MATERIALIZED (
        SELECT DISTINCT o.id,o.facility_id,o.patient_id,o.status
        FROM lab_orders o JOIN verification_targets t ON t.order_id=o.id
            AND t.facility_id=o.facility_id AND t.patient_id=o.patient_id
    ), verification_pending AS MATERIALIZED (
        SELECT r.order_id,o.facility_id,count(*) FILTER (WHERE r.verified_at IS NULL) AS pending_count,
            bool_or(r.entered_by_user_id=v.id) FILTER (WHERE r.verified_at IS NULL) AS has_own_entry,
            bool_or(r.facility_id<>o.facility_id OR r.patient_id<>o.patient_id) AS has_invalid_ownership
        FROM verification_parents o JOIN lab_results r
            ON r.order_id=o.id
        CROSS JOIN verification_viewer v
        WHERE v.id IS NOT NULL
        GROUP BY r.order_id,o.facility_id
    ), verification_orders AS MATERIALIZED (
        SELECT o.id,o.facility_id,o.patient_id,
            CASE WHEN v.id IS NULL OR p.has_invalid_ownership IS TRUE THEN 'unavailable'
                WHEN o.status='cancelled' AND p.pending_count>0 THEN 'unavailable'
                WHEN p.has_own_entry IS TRUE THEN 'own_entry'
                WHEN COALESCE(p.pending_count,0)=0 THEN 'no_pending_results'
                ELSE 'eligible' END AS eligibility
        FROM verification_parents o CROSS JOIN verification_viewer v
        LEFT JOIN verification_pending p ON p.order_id=o.id AND p.facility_id=o.facility_id
    )
    "#,
    );
}

pub(super) fn finish_orders(query: &mut QueryBuilder<'static, Postgres>) {
    rules(query,"SELECT DISTINCT id AS order_id,verification_facility_id AS facility_id,patient_id FROM visible_rows");
    query.push(
        r#"
    SELECT r.id,r.patient_id,r.encounter_id,r.visit_id,r.patient_code,r.priority,
        r.status,r.ordered_at,r.test_count,r.order_tests,r.specimens,
        COALESCE(o.eligibility,'unavailable') AS order_verification_eligibility
    FROM visible_rows r LEFT JOIN verification_orders o ON o.id=r.id
        AND o.facility_id=r.verification_facility_id AND o.patient_id=r.patient_id
    ORDER BY r.ordered_at DESC,r.id DESC
    "#,
    );
}

pub(super) fn finish_results(query: &mut QueryBuilder<'static, Postgres>) {
    rules(query,"SELECT DISTINCT order_id,verification_facility_id AS facility_id,patient_id FROM visible_rows");
    query.push(
        r#"
    SELECT r.id,r.order_id,r.specimen_id,r.patient_id,r.patient_code,r.test_id,
        r.test_name,r.value,r.unit,r.status,r.is_critical,r.entered_at,r.verified_at,r.ordered_definition,
        CASE WHEN v.id IS NULL OR o.id IS NULL OR o.eligibility='unavailable' THEN 'unavailable'
            WHEN r.verified_at IS NOT NULL THEN 'already_verified'
            WHEN r.verification_entrant=v.id THEN 'own_entry'
            ELSE 'eligible' END AS verification_eligibility,
        COALESCE(o.eligibility,'unavailable') AS order_verification_eligibility
    FROM visible_rows r CROSS JOIN verification_viewer v
    LEFT JOIN verification_orders o ON o.id=r.order_id
        AND o.facility_id=r.verification_facility_id AND o.patient_id=r.patient_id
    ORDER BY r.entered_at DESC,r.id DESC
    "#,
    );
}
