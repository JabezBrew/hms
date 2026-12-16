//! Observe the actual PostgreSQL wire, before the API filters or coalesces it.
use std::time::Duration;

use hms_db::{dashboard, laboratory, test_support::TestDb, ward};
use hms_domain::{deployment::DeploymentProfile, laboratory::LabPriority, ward::NursingTaskType};
use hms_events::RealtimeDeltaEnvelope;
use sqlx::postgres::PgListener;
use uuid::Uuid;

const CHANNEL: &str = "hms_realtime_v2";
const BARRIER: &str = "hms_test_notification_barrier";
type Shape = (&'static str, &'static str, &'static str);
const NOTIFICATIONS: Shape = (
    "notifications.summary_updated",
    "notification_summary",
    "unread",
);
const WARD: Shape = (
    "ward_board.projection_freshness",
    "ward_board_projection",
    "placement_revision",
);
const TASK: Shape = ("ward_board.task_state_changed", "ward_board_task", "status");
const LAB: Shape = (
    "laboratory.order_status_summary_updated",
    "laboratory_order_summary",
    "status",
);

async fn fixture() -> anyhow::Result<(TestDb, PgListener)> {
    anyhow::ensure!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "notification checks require a private database"
    );
    let db = TestDb::hospital().await?;
    let mut listener = PgListener::connect_with(db.pool()).await?;
    listener.listen_all([CHANNEL, BARRIER]).await?;
    Ok((db, listener))
}

// An independently committed marker follows every prior commit. Absence
// checks then need no sleeps or assumptions about notification latency.
async fn expect_empty(db: &TestDb, listener: &mut PgListener) -> anyhow::Result<()> {
    sqlx::query("SELECT pg_notify($1, '')")
        .bind(BARRIER)
        .execute(db.pool())
        .await?;
    let next = tokio::time::timeout(Duration::from_secs(5), listener.recv()).await??;
    assert!(
        next.channel() == BARRIER,
        "unexpected realtime notification"
    );
    Ok(())
}

async fn expect_delta(
    listener: &mut PgListener,
    facility: Uuid,
    shape: Shape,
) -> anyhow::Result<i64> {
    let next = tokio::time::timeout(Duration::from_secs(5), listener.recv()).await??;
    assert!(next.channel() == CHANNEL);
    assert!(next.payload().len() < 512);
    // Never print the raw notification or a failing field value. The typed
    // envelope requires all seven keys, but would ignore an eighth.
    let raw: serde_json::Value = serde_json::from_str(next.payload())?;
    assert!(raw.as_object().is_some_and(|object| object.len() == 7));
    let delta: RealtimeDeltaEnvelope = serde_json::from_str(next.payload())
        .map_err(|_| anyhow::anyhow!("invalid realtime envelope"))?;
    assert!(delta.validate().is_ok() && delta.version > 0);
    assert!(delta.facility_id == facility && delta.entity_id == facility);
    assert!(delta.event_type == shape.0 && delta.entity_type == shape.1);
    assert!(delta.changed_fields == [shape.2]);
    Ok(delta.version)
}

#[tokio::test]
async fn hints_coalesce_on_commit_and_disappear_on_rollback() -> anyhow::Result<()> {
    let (db, mut listener) = fixture().await?;
    let facility = db.facility_id();
    let owner = db.owner_user_id();
    let mut tx = db.pool().begin().await?;
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "INSERT INTO notifications (id, facility_id, recipient_user_id, notification_type, title, body, priority)
         SELECT gen_random_uuid(), $1, $2, 'system', 'Synthetic title', repeat('private', 100), 'normal'
         FROM generate_series(1, 3) RETURNING id",
    )
    .bind(facility)
    .bind(owner)
    .fetch_all(&mut *tx)
    .await?;
    assert_eq!(ids.len(), 3);
    expect_empty(&db, &mut listener).await?;
    tx.commit().await?;
    let first = expect_delta(&mut listener, facility, NOTIFICATIONS).await?;
    expect_empty(&db, &mut listener).await?;

    let mut tx = db.pool().begin().await?;
    let deleted = sqlx::query("DELETE FROM notifications WHERE facility_id=$1 AND id=$2")
        .bind(facility)
        .bind(ids[0])
        .execute(&mut *tx)
        .await?;
    assert_eq!(deleted.rows_affected(), 1);
    tx.rollback().await?;
    expect_empty(&db, &mut listener).await?;
    assert!(
        dashboard::mark_notification_read(db.pool(), facility, owner, ids[0], true)
            .await?
            .is_some()
    );
    assert!(expect_delta(&mut listener, facility, NOTIFICATIONS).await? > first);
    sqlx::query("DELETE FROM notifications WHERE facility_id=$1 AND id=$2")
        .bind(facility)
        .bind(ids[0])
        .execute(db.pool())
        .await?;
    expect_delta(&mut listener, facility, NOTIFICATIONS).await?;
    expect_empty(&db, &mut listener).await
}

#[tokio::test]
async fn changed_scope_wakes_each_facility_once() -> anyhow::Result<()> {
    let (db, mut listener) = fixture().await?;
    let pool = db.pool();
    let facility_id = db.facility_id();
    let other = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO facilities (id, code, name, deployment_profile)
         VALUES ($1, 'OTHER', 'Synthetic facility', 'hospital')",
    )
    .bind(other)
    .execute(pool)
    .await?;
    let ward = ward::create_ward(
        pool,
        ward::NewWard {
            id: Uuid::new_v4(),
            facility_id: other,
            code: "OTHER".into(),
            name: "Synthetic ward".into(),
        },
    )
    .await?;
    expect_delta(&mut listener, other, WARD).await?;

    // Only this empty synthetic ward changes scope. Both projections need
    // refreshing and neither may see the other's facility in its hint.
    sqlx::query("UPDATE wards SET facility_id=$1 WHERE facility_id=$2 AND id=$3")
        .bind(facility_id)
        .bind(other)
        .bind(ward.id)
        .execute(pool)
        .await?;
    let old = expect_delta(&mut listener, other, WARD).await?;
    let new = expect_delta(&mut listener, facility_id, WARD).await?;
    assert_eq!(old, new);
    expect_empty(&db, &mut listener).await
}

#[tokio::test]
async fn projection_hints_contain_only_allowlisted_metadata() -> anyhow::Result<()> {
    let (db, mut listener) = fixture().await?;
    let pool = db.pool();
    let facility_id = db.facility_id();
    let actor_user_id = db.owner_user_id();
    let scenario = db.scenario("realtime");
    let patient_id = scenario.registered_patient().await?.id;
    let place = scenario.ward_with_available_bed().await?;
    let ward_id = place.ward.id;
    expect_delta(&mut listener, facility_id, WARD).await?;
    let admission = ward::admit_patient(
        pool,
        ward::NewAdmission {
            id: Uuid::new_v4(),
            facility_id,
            patient_id,
            ward_id,
            bed_id: Some(place.bed.id),
            actor_user_id,
        },
    )
    .await?;
    expect_delta(&mut listener, facility_id, WARD).await?;
    // A wake alone is insufficient. The authoritative revision must also
    // change when a task enters or leaves the active ward's open window.
    let wards = [ward_id];
    let revision = || dashboard::realtime_ward_placement_revisions(pool, facility_id, &wards);
    let new_task = || ward::NewNursingTask {
        id: Uuid::new_v4(),
        facility_id,
        admission_case_id: admission.admission_id,
        patient_id,
        ward_id,
        task_type: NursingTaskType::Observation,
        title: Some("Synthetic title".into()),
        instruction: Some("Private instruction".into()),
        due_at: chrono::Utc::now(),
        assigned_to_user_id: Some(actor_user_id),
        actor_user_id,
    };
    let initial = revision().await?;
    let task = ward::create_nursing_task(pool, new_task()).await?;
    expect_delta(&mut listener, facility_id, TASK).await?;
    let open = revision().await?;
    assert!(initial != open);
    assert!(ward::cancel_nursing_task(pool, facility_id, task.id)
        .await?
        .is_some());
    expect_delta(&mut listener, facility_id, TASK).await?;
    assert!(revision().await? != open);
    let second = ward::create_nursing_task(pool, new_task()).await?;
    expect_delta(&mut listener, facility_id, TASK).await?;
    let before_delete = revision().await?;
    sqlx::query("DELETE FROM nursing_tasks WHERE facility_id=$1 AND id=$2 AND status='open'")
        .bind(facility_id)
        .bind(second.id)
        .execute(pool)
        .await?;
    expect_delta(&mut listener, facility_id, TASK).await?;
    assert!(revision().await? != before_delete);

    let test_id = sqlx::query_scalar(
        "SELECT id FROM lab_tests WHERE facility_id=$1 AND is_active ORDER BY id LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(pool)
    .await?;
    let order = laboratory::create_order(
        pool,
        laboratory::NewLabOrder {
            id: Uuid::new_v4(),
            facility_id,
            patient_id,
            encounter_id: None,
            visit_id: None,
            test_ids: vec![test_id],
            panel_ids: vec![],
            priority: LabPriority::Routine,
            actor_user_id,
        },
    )
    .await?;
    expect_delta(&mut listener, facility_id, LAB).await?;
    assert!(laboratory::cancel_order(
        pool,
        facility_id,
        order.id,
        actor_user_id,
        Some("Private reason".into()),
    )
    .await?
    .is_some());
    expect_delta(&mut listener, facility_id, LAB).await?;

    dashboard::refresh_dashboard_projection(pool, facility_id, DeploymentProfile::Hospital).await?;
    expect_delta(
        &mut listener,
        facility_id,
        (
            "dashboard.projection_freshness",
            "dashboard_projection",
            "generated_at",
        ),
    )
    .await?;
    expect_empty(&db, &mut listener).await
}
