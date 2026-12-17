use super::*;

const QUEUE: &str = "/api/v2/triage?limit=1";
const TASKS: &str = "/api/v2/nursing/tasks?limit=1";
const INTAKE: &str = "/api/v2/care-areas/emergency/intake";

async fn toggle_emergency(app: &TestApp, owner: &Actor, enabled: bool) {
    assert_eq!(
        api_patch_json(
            app.clone(),
            owner,
            "/api/v2/admin/features/emergency",
            json!({"enabled":enabled})
        )
        .await
        .status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn clinic_emergency_intake_and_handoff_work_without_inpatient_access() {
    let database = Arc::new(hms_db::test_support::TestDatabase::create().unwrap());
    let mut config = Config::for_tests_with_database_url(database.database_url().to_owned());
    config.deployment_profile = DeploymentProfile::Clinic;
    let app = app_with_config(config, database).await;
    enroll_owner_test_passkey(&app).await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    toggle_emergency(&app, &owner, true).await;
    let user = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    grant_test_permission(&app, user, PermissionCode::NursingTaskManage).await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    // Enabling a service and holding the shared permission do not grant staff access.
    assert_eq!(
        api_get(app.clone(), &owner, QUEUE).await.status(),
        StatusCode::FORBIDDEN
    );
    grant_test_feature(&app, user, FeatureKey::Emergency).await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    assert_eq!(
        api_get(app.clone(), &owner, TASKS).await.status(),
        StatusCode::FORBIDDEN
    );
    let patient = assert_json_status(api_post_json(app.clone(),&owner,"/api/v2/patients", json!({
        "first_name":"Synthetic", "last_name":"Emergencyclinic", "date_of_birth":"1995-04-12", "sex":"female"
    })).await, StatusCode::OK).await;
    let intake = assert_json_status(api_post_json(app.clone(),&owner,INTAKE, json!({
        "patient_id":patient["data"]["id"],"acuity":"urgent","idempotency_key":"clinic-emergency-http"
    })).await, StatusCode::OK).await;
    let id = intake["data"]["triage"]["id"].as_str().unwrap();
    let work = assert_json_status(
        api_get(app.clone(), &owner, "/api/v2/care-areas/my-work").await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(work["data"]["emergency"]["waiting_triage"][0]["id"], id);
    assert_eq!(
        api_get(app.clone(), &owner, QUEUE).await.status(),
        StatusCode::OK
    );

    // An active directory entry alone must not qualify a recipient for assignment.
    let limited = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    sqlx::query(
        "INSERT INTO staff_profiles (id, facility_id, user_id, employee_id, department, position, hire_date)
         VALUES ($1, $2, $3, 'ED-LIMITED-TEST', 'Emergency', 'Triage clinician', CURRENT_DATE)
         ON CONFLICT (user_id) DO NOTHING",
    ).bind(Uuid::new_v4()).bind(app.state().facility_id()).bind(limited)
        .execute(&app.db_pool().await).await.unwrap();
    let rejected = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            format!("/api/v2/triage/{id}/assign"),
            json!({"assigned_to_user_id":limited}),
        )
        .await,
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(rejected["error"]["code"], "triage_assignee_unavailable");
    assert_eq!(
        api_post_json(
            app.clone(),
            &owner,
            format!("/api/v2/triage/{id}/assessment"),
            json!({"acuity":"urgent"})
        )
        .await
        .status(),
        StatusCode::OK
    );
    assert_eq!(
        api_get(app, &owner, format!("/api/v2/triage/{id}/clinic-handoff"))
            .await
            .status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn hospital_disabling_emergency_preserves_nursing_and_blocks_encounter_bypass() {
    let app = app().await;
    // The nursing board always needs full clinical visibility. Confirm the
    // baseline first so a role or visibility denial cannot mask this test.
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
        PatientDataVisibility::FullClinical,
    )
    .await;
    enroll_owner_test_passkey(&app).await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    assert_eq!(
        api_get(app.clone(), &owner, TASKS).await.status(),
        StatusCode::OK
    );
    toggle_emergency(&app, &owner, false).await;
    assert_eq!(
        api_get(app.clone(), &owner, TASKS).await.status(),
        StatusCode::OK
    );
    assert_eq!(
        api_get(app.clone(), &owner, QUEUE).await.status(),
        StatusCode::FORBIDDEN
    );
    let patient = Uuid::new_v4();
    assert_eq!(
        api_post_json(
            app.clone(),
            &owner,
            INTAKE,
            json!({
                "patient_id":patient,"acuity":"urgent","idempotency_key":"disabled-emergency-http"
            })
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    for kind in ["emergency", "triage"] {
        assert_eq!(
            api_post_json(
                app.clone(),
                &owner,
                "/api/v2/encounters",
                json!({"patient_id":patient, "encounter_type":kind})
            )
            .await
            .status(),
            StatusCode::FORBIDDEN
        );
    }
}
