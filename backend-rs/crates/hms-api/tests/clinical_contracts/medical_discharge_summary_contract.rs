use crate::support::*;

async fn command(
    app: &TestApp,
    token: &str,
    method: Method,
    path: &str,
    body: Option<Value>,
    expected: StatusCode,
) -> Value {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header(AUTHORIZATION, format!("Bearer {token}"))
                .header("content-type", "application/json")
                .body(body.map_or_else(Body::empty, |value| Body::from(value.to_string())))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_json_status(response, expected).await
}

#[tokio::test]
async fn authored_medical_summary_alone_clears_exact_case_and_retains_reviewed_revision() {
    let app = app().await;
    let db = app.db_pool().await;
    let facility = app.state().facility_id();
    let owner = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let patient: Uuid = sqlx::query_scalar("SELECT id FROM patients WHERE facility_id=$1 LIMIT 1")
        .bind(facility)
        .fetch_one(&db)
        .await
        .unwrap();
    let staff: Uuid = sqlx::query_scalar("INSERT INTO staff_profiles(id,facility_id,user_id,employee_id,department,position,hire_date)
        VALUES(gen_random_uuid(),$1,$2,'SUMMARY-AUTHOR','Medicine','Practitioner',current_date)
        ON CONFLICT(user_id) DO UPDATE SET position=staff_profiles.position RETURNING id")
        .bind(facility).bind(owner).fetch_one(&db).await.unwrap();
    sqlx::query("INSERT INTO practitioner_profiles(id,facility_id,staff_id,license_number,specialization,qualification)
        VALUES(gen_random_uuid(),$1,$2,'SUMMARY-AUTHOR','Medicine','Synthetic') ON CONFLICT(staff_id) DO NOTHING")
        .bind(facility).bind(staff).execute(&db).await.unwrap();
    let encounter: Uuid = sqlx::query_scalar(
        "INSERT INTO encounters(id,facility_id,patient_id,encounter_type,status,created_by_user_id)
        VALUES(gen_random_uuid(),$1,$2,'inpatient','in_progress',$3) RETURNING id",
    )
    .bind(facility)
    .bind(patient)
    .bind(owner)
    .fetch_one(&db)
    .await
    .unwrap();
    let admission: Uuid = sqlx::query_scalar("INSERT INTO admission_cases(id,facility_id,patient_id,ward_id,status,encounter_id)
        SELECT gen_random_uuid(),$1,$2,id,'admitted',$3 FROM wards WHERE facility_id=$1 LIMIT 1 RETURNING id")
        .bind(facility).bind(patient).bind(encounter).fetch_one(&db).await.unwrap();
    sqlx::query("INSERT INTO patient_contexts(id,facility_id,user_id,patient_id,context_kind) VALUES(gen_random_uuid(),$1,$2,$3,'inpatient') ON CONFLICT DO NOTHING")
        .bind(facility).bind(owner).bind(patient).execute(&db).await.unwrap();
    grant_test_feature(&app, owner, FeatureKey::Admissions).await;
    grant_test_feature(&app, owner, FeatureKey::Encounters).await;
    grant_test_feature(&app, owner, FeatureKey::Patients).await;
    grant_test_permission(&app, owner, PermissionCode::ClinicalDocumentationView).await;
    grant_test_permission(&app, owner, PermissionCode::ClinicalDocumentationManage).await;
    grant_test_permission(&app, owner, PermissionCode::PatientDemographicsView).await;
    grant_test_patient_visibility(&app, owner, PatientDataVisibility::FullClinical).await;
    grant_test_patient_visibility(&app, owner, PatientDataVisibility::Demographics).await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let discharge = command(
        &app,
        &token,
        Method::POST,
        "/api/v2/discharges",
        Some(json!({"admission_case_id":admission})),
        StatusCode::OK,
    )
    .await;
    let case_id = discharge["data"]["id"].as_str().unwrap();
    let template = command(&app,&token,Method::POST,"/api/v2/clinical/note-templates/record",
        Some(json!({"client_request_id":Uuid::new_v4(),"title":"Discharge summary","note_type":"doctor_note","is_active":true,
          "body_template":"Synthetic discharge summary template"})),StatusCode::OK).await;
    let revision = &template["data"]["template"]["current_revision_id"];
    let saved = command(&app,&token,Method::POST,&format!("/api/v2/patients/{patient}/clinical/notes/record"),
        Some(json!({"client_request_id":Uuid::new_v4(),"encounter_id":encounter,"template_revision_id":revision,
          "note_type":"doctor_note","title":"Discharge summary","body":"Synthetic reviewed discharge plan"})),StatusCode::OK).await;
    let note = saved["data"]["note"]["id"].as_str().unwrap();
    let summary_status = |response: Value| {
        response["data"]["blockers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["blocker_type"] == "discharge_summary")
            .unwrap()["status"]
            .clone()
    };
    let discharge_path = format!("/api/v2/discharges/{case_id}");
    assert_eq!(
        summary_status(
            command(
                &app,
                &token,
                Method::GET,
                &discharge_path,
                None,
                StatusCode::OK
            )
            .await
        ),
        "pending"
    );
    let amendment = |version| json!({"client_request_id":Uuid::new_v4(),"expected_version":version,"reason":"Synthetic reason","body":"Synthetic amendment"});
    let amend_path = format!("/api/v2/clinical/notes/{note}/amendments");
    command(
        &app,
        &token,
        Method::POST,
        &amend_path,
        Some(amendment(1)),
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        summary_status(
            command(
                &app,
                &token,
                Method::GET,
                &discharge_path,
                None,
                StatusCode::OK
            )
            .await
        ),
        "pending"
    );
    let request_id = Uuid::new_v4();
    let summary_path = format!("/api/v2/discharges/{case_id}/medical-summary");
    let submit = |version| json!({"client_request_id":request_id,"note_id":note,"expected_template_revision_id":revision,"expected_version":version});
    command(
        &app,
        &token,
        Method::POST,
        &summary_path,
        Some(submit(1)),
        StatusCode::CONFLICT,
    )
    .await;
    let published = command(
        &app,
        &token,
        Method::POST,
        &summary_path,
        Some(submit(2)),
        StatusCode::OK,
    )
    .await;
    assert_eq!(published["data"]["note_version"], 2);
    assert_eq!(published["data"]["replayed"], false);
    assert!(published["data"].get("body").is_none());
    assert_eq!(
        summary_status(
            command(
                &app,
                &token,
                Method::GET,
                &discharge_path,
                None,
                StatusCode::OK
            )
            .await
        ),
        "completed"
    );
    let mut subsequent = amendment(2);
    subsequent["body"] = json!("Synthetic later amendment");
    command(
        &app,
        &token,
        Method::POST,
        &amend_path,
        Some(subsequent),
        StatusCode::OK,
    )
    .await;
    let recovered = command(
        &app,
        &token,
        Method::GET,
        &format!("{summary_path}/requests/{request_id}"),
        None,
        StatusCode::OK,
    )
    .await;
    assert_eq!(recovered["data"]["note_version"], 2);
    assert_eq!(recovered["data"]["replayed"], true);
    assert_eq!(
        recovered["data"]["submitted_at"],
        published["data"]["submitted_at"]
    );
    assert_eq!(
        command(
            &app,
            &token,
            Method::POST,
            &summary_path,
            Some(submit(2)),
            StatusCode::OK
        )
        .await["data"],
        recovered["data"]
    );
}
