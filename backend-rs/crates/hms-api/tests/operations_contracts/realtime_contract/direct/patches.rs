//! Exercise the opt-in payload on an actual socket. Legacy streams still use
//! the seven-field hints asserted by the parent contracts.
use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Utc};
use hms_db::{laboratory, provision, ward};
use hms_domain::ward::NursingTaskType;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

async fn direct_app() -> TestApp {
    let (mut config, db) = hospital_app_database();
    config.direct_database_url = Some(config.database_url.clone());
    app_with_config(config, db).await
}

// Compare the whole allowlist without disclosing any unexpected field or body
// if this test detects a leak.
async fn read_delta(
    socket: &mut Upgraded,
    facility: Uuid,
    channel: &str,
    event: &str,
    entity: &str,
    fields: &[&str],
    previous: Option<i64>,
) -> Value {
    let (opcode, bytes) = timeout(EVENT_TIMEOUT, read_application_frame(socket))
        .await
        .expect("committed change received")
        .expect("socket read succeeds");
    assert_eq!(opcode, 1);
    assert!(bytes.len() <= 2048);
    let raw: Value = serde_json::from_slice(&bytes).unwrap();
    let scope = URL_SAFE_NO_PAD.encode(&Sha256::digest(facility.as_bytes())[..9]);
    assert!(raw.as_object().is_some_and(|m| m.len() == 4));
    assert!(raw["message_type"] == "delta");
    assert!(raw["channel_name"] == format!("facility:{scope}:{channel}"));
    let _: DateTime<Utc> = serde_json::from_value(raw["generated_at"].clone()).unwrap();
    let payload = &raw["payload"];
    let version = payload["version"].as_i64().unwrap();
    assert!(version > 0);
    let _: DateTime<Utc> = serde_json::from_value(payload["occurred_at"].clone()).unwrap();
    let mut expected = json!({
        "facility_id": facility,
        "entity_id": facility,
        "entity_type": entity,
        "event_type": event,
        "changed_fields": fields,
        "occurred_at": payload["occurred_at"],
        "version": version
    });
    if let Some(prior) = previous {
        assert!(version > prior);
        assert!(payload["patch"].is_object());
        expected["previous_version"] = json!(prior);
        expected["patch"] = payload["patch"].clone();
    }
    assert!(*payload == expected, "strict realtime payload contract");
    raw["payload"].clone()
}

fn version(payload: &Value) -> i64 {
    payload["version"].as_i64().unwrap()
}

async fn dashboard_delta(socket: &mut Upgraded, facility: Uuid, previous: Option<i64>) -> Value {
    read_delta(
        socket,
        facility,
        "dashboard",
        "dashboard.projection_freshness",
        "dashboard_projection",
        &["generated_at"],
        previous,
    )
    .await
}

#[tokio::test]
async fn dashboard_patches_only_committed_freshness_and_stop_on_revocation() {
    let app = direct_app().await;
    let server = Loopback::start(&app).await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let mode = "channel_kind=dashboard&continuous=true&patches=true";
    let mut socket = subscribe(&server, &token, mode).await;
    let mut previous = version(&dashboard_delta(&mut socket, facility, None).await);
    wait_for_listener(&pool, true).await;
    for _ in 0..2 {
        let committed =
            dashboard::refresh_dashboard_projection(&pool, facility, DeploymentProfile::Hospital)
                .await
                .unwrap();
        let frame = dashboard_delta(&mut socket, facility, Some(previous)).await;
        assert!(frame["patch"] == json!({"generated_at": committed.generated_at}));
        assert!(frame["occurred_at"] == frame["patch"]["generated_at"]);
        previous = version(&frame);
    }
    sqlx::query("UPDATE refresh_sessions SET revoked_at = clock_timestamp() WHERE session_id = $1")
        .bind(access_claims(&token).session_id)
        .execute(&pool)
        .await
        .unwrap();
    dashboard::refresh_dashboard_projection(&pool, facility, DeploymentProfile::Hospital)
        .await
        .unwrap();
    assert_closed(&mut socket, 4003, EVENT_TIMEOUT).await;
}

#[tokio::test]
async fn lab_status_is_pinned_to_the_selected_order_even_with_shared_wakeups() {
    let app = direct_app().await;
    let server = Loopback::start(&app).await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let (limited, _, _) = login(app.clone(), "limited@hms.local").await;
    let actor = access_claims(&token).sub;
    let mode = |id| format!("channel_kind=laboratory&order_id={id}&continuous=true&patches=true");
    let event = "laboratory.order_status_summary_updated";
    let orders = [Uuid::new_v4(), Uuid::new_v4()];
    let mut subscriptions = Vec::new();
    for id in orders {
        laboratory::create_order(
            &pool,
            laboratory::NewLabOrder {
                id,
                facility_id: facility,
                patient_id: Uuid::from_u128(provision::PATIENT_ONE_ID),
                encounter_id: None,
                visit_id: None,
                test_ids: vec![Uuid::from_u128(provision::DEFAULT_LAB_TEST_FBC_ID)],
                panel_ids: Vec::new(),
                priority: LabPriority::Routine,
                actor_user_id: actor,
            },
        )
        .await
        .unwrap();
        assert_eq!(
            server
                .browser_request(&mode(id), &limited, Some(TRUSTED_ORIGIN))
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
        let mut socket = subscribe(&server, &token, &mode(id)).await;
        let initial = read_delta(
            &mut socket,
            facility,
            "laboratory",
            event,
            "laboratory_order_summary",
            &["status"],
            None,
        )
        .await;
        subscriptions.push((socket, version(&initial), id));
    }
    wait_for_listener(&pool, true).await;
    // The first order's delivery is a barrier. If it was incorrectly sent
    // to both, the next socket's first message will have the wrong timestamp.
    for (mut socket, previous, id) in subscriptions {
        assert!(laboratory::cancel_order(
            &pool,
            facility,
            id,
            actor,
            Some("Synthetic private reason".into())
        )
        .await
        .unwrap()
        .is_some());
        let updated_at: DateTime<Utc> =
            sqlx::query_scalar("SELECT updated_at FROM lab_orders WHERE facility_id=$1 AND id=$2")
                .bind(facility)
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
        let frame = read_delta(
            &mut socket,
            facility,
            "laboratory",
            event,
            "laboratory_order_summary",
            &["status"],
            Some(previous),
        )
        .await;
        assert!(frame["patch"] == json!({"status": "cancelled"}));
        assert!(frame["occurred_at"] == json!(updated_at));
    }
}

async fn ward_hint(socket: &mut Upgraded, facility: Uuid) -> i64 {
    let frame = read_delta(
        socket,
        facility,
        "ward_board",
        "ward_board.projection_freshness",
        "ward_board_projection",
        &["placement_revision"],
        None,
    )
    .await;
    version(&frame)
}

async fn board_viewer(app: &TestApp, ward_id: Uuid) -> String {
    let user = Uuid::from_u128(provision::LIMITED_USER_ID);
    grant_test_permission(app, user, PermissionCode::WardView).await;
    grant_test_permission(app, user, PermissionCode::PatientDemographicsView).await;
    grant_test_feature(app, user, FeatureKey::Wards).await;
    grant_test_patient_visibility(app, user, PatientDataVisibility::Demographics).await;
    let practitioner = create_test_practitioner_for_user(app, user, "RT-VIEW", "RT-VIEW").await;
    ward::create_ward_staff_assignment(
        &app.db_pool().await,
        ward::NewWardStaffAssignment {
            id: Uuid::new_v4(),
            facility_id: app.state().facility_id(),
            ward_id,
            practitioner_id: practitioner,
            role_code: "attending_physician".into(),
            role_name: "Attending Physician".into(),
            role_category: WardStaffRoleCategory::Medical,
            is_active: true,
            is_primary: false,
            actor_user_id: Uuid::from_u128(provision::OWNER_USER_ID),
        },
    )
    .await
    .unwrap()
    .expect("board viewer is assigned");
    login(app.clone(), "limited@hms.local").await.0
}

#[tokio::test]
async fn ward_task_patches_require_nursing_access_and_an_exact_transition() {
    let app = direct_app().await;
    let server = Loopback::start(&app).await;
    let pool = app.db_pool().await;
    let facility_id = app.state().facility_id();
    let actor_user_id = Uuid::from_u128(provision::OWNER_USER_ID);
    grant_test_patient_visibility(&app, actor_user_id, PatientDataVisibility::FullClinical).await;
    grant_test_permission(&app, actor_user_id, PermissionCode::NursingTaskManage).await;
    grant_test_feature(&app, actor_user_id, FeatureKey::Nursing).await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let ward_id = Uuid::new_v4();
    ward::create_ward(
        &pool,
        ward::NewWard {
            id: ward_id,
            facility_id,
            code: "RT-PATCH".into(),
            name: "Synthetic ward".into(),
        },
    )
    .await
    .unwrap();
    let bed = Uuid::new_v4();
    ward::create_bed(
        &pool,
        ward::NewBed {
            id: bed,
            facility_id,
            ward_id,
            section_id: None,
            bed_code: "RT-BED".into(),
            actor_user_id,
        },
    )
    .await
    .unwrap();
    let patient_id = Uuid::from_u128(provision::PATIENT_ONE_ID);
    let admission_case_id = Uuid::new_v4();
    let admission = ward::admit_patient(
        &pool,
        ward::NewAdmission {
            id: admission_case_id,
            facility_id,
            patient_id,
            ward_id,
            bed_id: Some(bed),
            actor_user_id,
        },
    )
    .await
    .unwrap();
    let viewer = board_viewer(&app, ward_id).await;
    let mode = format!("channel_kind=ward_board&ward_id={ward_id}&continuous=true&patches=true");
    let mut socket = subscribe(&server, &token, &mode).await;
    let mut restricted = subscribe(&server, &viewer, &mode).await;
    let initial = ward_hint(&mut socket, facility_id).await;
    ward_hint(&mut restricted, facility_id).await;
    wait_for_listener(&pool, true).await;

    let task = ward::create_nursing_task(
        &pool,
        ward::NewNursingTask {
            id: Uuid::new_v4(),
            facility_id,
            admission_case_id,
            patient_id,
            ward_id,
            task_type: NursingTaskType::Observation,
            title: Some("Private synthetic title".into()),
            instruction: Some("Private synthetic instruction".into()),
            due_at: Utc::now() - chrono::Duration::minutes(30),
            assigned_to_user_id: None,
            actor_user_id,
        },
    )
    .await
    .unwrap();
    let queue = read_delta(
        &mut socket,
        facility_id,
        "ward_board",
        "ward_board.queue_status_updated",
        "ward_board_projection",
        &[
            "open_tasks",
            "overdue",
            "next_nursing_task_due_at",
            "last_updated",
        ],
        Some(initial),
    )
    .await;
    let key = format!(
        "{:x}",
        Sha256::digest(admission_case_id.to_string().as_bytes())
    );
    assert!(
        queue["patch"]
            == json!({
                "admission_key": key,
                "placement_revision": admission.placement_revision,
                "open_tasks": 1,
                "overdue": 1,
                "next_nursing_task_due_at": task.due_at,
                "last_updated": queue["occurred_at"]
            })
    );
    ward_hint(&mut restricted, facility_id).await;

    assert!(ward::complete_nursing_task(&pool, facility_id, task.id)
        .await
        .unwrap()
        .is_some());
    let completed = read_delta(
        &mut socket,
        facility_id,
        "ward_board",
        "ward_board.task_state_changed",
        "ward_board_task",
        &[
            "status",
            "open_tasks",
            "overdue",
            "next_nursing_task_due_at",
            "last_updated",
        ],
        Some(version(&queue)),
    )
    .await;
    assert!(
        completed["patch"]
            == json!({
                "admission_key": key,
                "placement_revision": admission.placement_revision,
                "open_tasks": 0,
                "overdue": 0,
                "next_nursing_task_due_at": null,
                "last_updated": completed["occurred_at"],
                "task_id": task.id,
                "status": "completed"
            })
    );
    ward_hint(&mut restricted, facility_id).await;

    // A single commit creates two tasks. No single-row patch can describe
    // this transition, even for the subscriber with full nursing access.
    let inserted = sqlx::query(
        "INSERT INTO nursing_tasks
         (id,facility_id,admission_case_id,patient_id,ward_id,task_type,status,due_at,created_by_user_id)
         SELECT gen_random_uuid(),facility_id,admission_case_id,patient_id,ward_id,
                task_type,'open',due_at,created_by_user_id
         FROM nursing_tasks CROSS JOIN generate_series(1,2)
         WHERE facility_id=$1 AND id=$2",
    ).bind(facility_id).bind(task.id).execute(&pool).await.unwrap();
    assert_eq!(inserted.rows_affected(), 2);
    assert!(ward_hint(&mut socket, facility_id).await > version(&completed));
    ward_hint(&mut restricted, facility_id).await;
}
