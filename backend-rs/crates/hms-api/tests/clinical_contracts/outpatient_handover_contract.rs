use crate::support::*;

#[tokio::test]
async fn outpatient_handover_binds_the_exact_visit_and_keeps_immutable_evidence() {
    let app = app().await;
    let facility = app.state().facility_id();
    let pool = app.db_pool().await;
    let user = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    grant_test_patient_visibility(&app, user, PatientDataVisibility::FullClinical).await;
    let actor = Actor::login(&app, "owner@hms.local").await;
    let patient = Uuid::new_v4();
    sqlx::query("INSERT INTO patients (id,facility_id,patient_code,first_name,last_name,date_of_birth,sex,status,record_status,vital_status) VALUES ($1,$2,'SYN-OPD-HANDOVER','Synthetic','Outpatient','1990-03-18','female','active','registered','presumed_alive')")
        .bind(patient).bind(facility).execute(&pool).await.unwrap();
    let clinic: Uuid =
        sqlx::query_scalar("SELECT id FROM clinics WHERE facility_id=$1 AND is_active LIMIT 1")
            .bind(facility)
            .fetch_one(&pool)
            .await
            .unwrap();
    let visit = Uuid::new_v4();
    let other_visit = Uuid::new_v4();
    for id in [visit, other_visit] {
        sqlx::query("INSERT INTO visits (id,facility_id,patient_id,clinic_id,status) VALUES ($1,$2,$3,$4,'waiting')")
            .bind(id).bind(facility).bind(patient).bind(clinic).execute(&pool).await.unwrap();
    }
    let encounter = assert_json_status(
        api_post_json(
            app.clone(),
            &actor,
            "/api/v2/encounters",
            json!({"patient_id":patient,"visit_id":visit,"encounter_type":"outpatient"}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let encounter = encounter["data"]["id"].as_str().unwrap();
    let route = "/api/v2/nursing/outpatient-handovers";
    let scope = format!("?patient_id={patient}&visit_id={visit}&encounter_id={encounter}");
    let list = format!("{route}{scope}");
    let request = json!({
        "client_request_id": Uuid::new_v4(), "shift_date": "2026-12-10", "shift_type": "day", "intended_recipient_user_id": user,
        "narrative": { "patient_condition": "Synthetic outpatient evidence", "ongoing_issues": "", "pending_tasks": "", "medication_changes": "", "key_events": "", "care_plan_updates": "", "family_updates": "" }
    });
    let denied = assert_forbidden(api_get(app.clone(), &actor, list.as_str()).await).await;
    assert_eq!(denied["error"]["code"], "outpatient_handover_access_denied");

    sqlx::query("INSERT INTO patient_contexts (id,facility_id,user_id,patient_id,context_kind) VALUES (gen_random_uuid(),$1,$2,$3,'assigned')")
        .bind(facility).bind(user).bind(patient).execute(&pool).await.unwrap();
    let denied =
        assert_forbidden(api_post_json(app.clone(), &actor, list.as_str(), request.clone()).await)
            .await;
    assert_eq!(
        denied["error"]["code"],
        "outpatient_handover_assignment_required"
    );

    assert_json_status(
        api_post_json(
            app.clone(),
            &actor,
            format!("/api/v2/encounters/{encounter}/care-team"),
            json!({"user_id":user,"role":"nurse"}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let options = assert_json_status(
        api_get(app.clone(), &actor, format!("{route}/recipients{scope}")).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(options["data"][0]["user_id"], user.to_string());
    let mismatch =
        format!("{route}?patient_id={patient}&visit_id={other_visit}&encounter_id={encounter}");
    assert_json_status(
        api_post_json(app.clone(), &actor, mismatch.as_str(), request.clone()).await,
        StatusCode::NOT_FOUND,
    )
    .await;

    let original = assert_json_status(
        api_post_json(app.clone(), &actor, list.as_str(), request.clone()).await,
        StatusCode::OK,
    )
    .await;
    let root = &original["data"]["handover"];
    let id = root["id"].as_str().unwrap();
    let initial_revision = root["current"]["id"].as_str().unwrap();
    assert_eq!(root["patient_id"], patient.to_string());
    assert_eq!(root["visit_id"], visit.to_string());
    assert_eq!(root["encounter_id"], encounter);
    assert!(root.get("admission_case_id").is_none());
    let listing = assert_json_status(
        api_get(app.clone(), &actor, list.as_str()).await,
        StatusCode::OK,
    )
    .await;
    assert!(listing["data"][0].get("current").is_none());
    let wrong_workflow = assert_json_status(
        api_get(
            app.clone(),
            &actor,
            format!("/api/v2/nursing/patient-handovers/{id}"),
        )
        .await,
        StatusCode::NOT_FOUND,
    )
    .await;
    assert_eq!(
        wrong_workflow["error"]["code"],
        "patient_handover_not_found"
    );
    let rebound = api_patch_json(
        app.clone(),
        &actor,
        format!("/api/v2/encounters/{encounter}"),
        json!({"visit_id":other_visit}),
    )
    .await;
    assert_json_status(rebound, StatusCode::CONFLICT).await;

    let amend = json!({"client_request_id":Uuid::new_v4(),"expected_revision":1,"shift_date":"2026-12-10","shift_type":"evening","intended_recipient_user_id":user,"narrative":request["narrative"],"reason":"Synthetic correction"});
    let updated = assert_json_status(
        api_post_json(
            app.clone(),
            &actor,
            format!("{route}/{id}/amend{scope}"),
            amend,
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(updated["data"]["handover"]["revision"], 2);
    let saved = assert_json_status(
        api_get(
            app.clone(),
            &actor,
            format!("{route}/{id}/revisions/{initial_revision}{scope}"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(saved["data"], root["current"]);

    assert_json_status(
        api_post_json(
            app.clone(),
            &actor,
            format!("/api/v2/encounters/{encounter}/complete"),
            json!({}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let mut new_request = request.clone();
    new_request["client_request_id"] = json!(Uuid::new_v4());
    let closed = assert_json_status(
        api_post_json(app.clone(), &actor, list.as_str(), new_request).await,
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(
        closed["error"]["code"],
        "outpatient_handover_consultation_closed"
    );
    let replay = assert_json_status(
        api_post_json(app.clone(), &actor, list.as_str(), request.clone()).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(replay["data"]["handover"], *root);
    let void = json!({"client_request_id":Uuid::new_v4(),"expected_revision":2,"reason":"Synthetic duplicate"});
    let voided = assert_json_status(
        api_post_json(
            app.clone(),
            &actor,
            format!("{route}/{id}/void{scope}"),
            void,
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(voided["data"]["handover"]["status"], "voided");
    let key = request["client_request_id"].as_str().unwrap();
    let receipt = format!("{route}/requests/{key}{scope}");
    let recovered = assert_json_status(
        api_get(app.clone(), &actor, receipt.as_str()).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(recovered["data"]["handover"], *root);
    let history = assert_json_status(
        api_get(
            app.clone(),
            &actor,
            format!("{route}/{id}/history{scope}&limit=2"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(history["page"]["has_next"], true);
    assert!(history["data"][0].get("narrative").is_none());

    sqlx::query("UPDATE encounter_care_team_assignments SET is_active=false WHERE encounter_id=$1 AND user_id=$2 AND role='nurse'")
        .bind(Uuid::parse_str(encounter).unwrap()).bind(user).execute(&pool).await.unwrap();
    assert_forbidden(api_get(app, &actor, receipt).await).await;
}
