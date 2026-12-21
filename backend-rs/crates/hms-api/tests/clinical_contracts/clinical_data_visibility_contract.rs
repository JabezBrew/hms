use crate::support::*;

async fn call(
    app: &TestApp,
    token: &str,
    method: Method,
    path: impl AsRef<str>,
    body: Value,
) -> axum::response::Response {
    app.clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path.as_ref())
                .header(AUTHORIZATION, format!("Bearer {token}"))
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap()
}
async fn set_visibility(app: &TestApp, visibility: Option<PatientDataVisibility>) -> String {
    let owner = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    sqlx::query(
        "DELETE FROM user_patient_visibility WHERE user_id=$1 AND visibility<>'demographics'",
    )
    .bind(owner)
    .execute(&app.db_pool().await)
    .await
    .unwrap();
    if let Some(value) = visibility {
        grant_test_patient_visibility(app, owner, value).await;
    } else {
        sqlx::query("UPDATE users SET permission_version=permission_version+1 WHERE id=$1")
            .bind(owner)
            .execute(&app.db_pool().await)
            .await
            .unwrap();
    }
    login(app.clone(), "owner@hms.local").await.0
}
async fn saved(app: &TestApp, token: &str, path: String, payload: Value) -> Value {
    let response = call(app, token, Method::POST, path, payload).await;
    assert_eq!(
        response.status(),
        StatusCode::OK,
        "explicit full-clinical fixture must save"
    );
    json_body(response).await["data"].clone()
}
async fn denied(app: &TestApp, token: &str, method: Method, path: String, payload: Value) {
    let response = call(app, token, method, path, payload).await;
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    assert!(!json_body(response)
        .await
        .to_string()
        .contains("SYNTHETIC-PROTECTED"));
}
struct Fixture {
    app: TestApp,
    patient: Uuid,
    prescription: Uuid,
    note: Uuid,
    allergy: Uuid,
    problem: Uuid,
}
async fn fixture() -> Fixture {
    let app = app().await;
    let token = set_visibility(&app, Some(PatientDataVisibility::FullClinical)).await;
    let patient = sqlx::query_scalar("SELECT id FROM patients WHERE facility_id=$1 LIMIT 1")
        .bind(app.state().facility_id())
        .fetch_one(&app.db_pool().await)
        .await
        .unwrap();
    let prefix = format!("/api/v2/patients/{patient}/clinical");
    let prescription=saved(&app,&token,format!("{prefix}/prescriptions"),json!({"medication_name":"SYNTHETIC-PROTECTED-MEDICATION","dose":"1 tablet","route":"oral","frequency":"daily","instructions":"SYNTHETIC-PROTECTED-INSTRUCTIONS","reason":"SYNTHETIC-PROTECTED-REASON"})).await;
    let note=saved(&app,&token,format!("{prefix}/notes/record"),json!({"client_request_id":Uuid::new_v4(),"note_type":"doctor_note","title":"Synthetic review","body":"SYNTHETIC-PROTECTED-NARRATIVE"})).await;
    let allergy=saved(&app,&token,format!("{prefix}/allergies"),json!({"substance":"SYNTHETIC-PROTECTED-ALLERGY","reaction":"Synthetic reaction","severity":"mild"})).await;
    let problem = saved(
        &app,
        &token,
        format!("{prefix}/problems"),
        json!({"label":"SYNTHETIC-PROTECTED-PROBLEM"}),
    )
    .await;
    saved(
        &app,
        &token,
        format!("{prefix}/chart-entries"),
        json!({"entry_type":"pulse","measured_at":Utc::now(),"value":"80","unit":"beats/min"}),
    )
    .await;
    Fixture {
        app,
        patient,
        prescription: Uuid::parse_str(prescription["id"].as_str().unwrap()).unwrap(),
        note: Uuid::parse_str(note["note"]["id"].as_str().unwrap()).unwrap(),
        allergy: Uuid::parse_str(allergy["id"].as_str().unwrap()).unwrap(),
        problem: Uuid::parse_str(problem["id"].as_str().unwrap()).unwrap(),
    }
}

#[tokio::test]
async fn demographics_and_workflow_permissions_do_not_expose_or_mutate_clinical_data() {
    let f = fixture().await;
    let token = set_visibility(&f.app, None).await;
    let before_allergies: i64 =
        sqlx::query_scalar("SELECT count(*) FROM patient_allergies WHERE patient_id=$1")
            .bind(f.patient)
            .fetch_one(&f.app.db_pool().await)
            .await
            .unwrap();
    for collection in [
        "prescriptions",
        "notes",
        "allergies",
        "problems",
        "chart-entries",
    ] {
        denied(
            &f.app,
            &token,
            Method::GET,
            format!("/api/v2/patients/{}/clinical/{collection}", f.patient),
            Value::Null,
        )
        .await;
    }
    for (collection, id) in [
        ("prescriptions", f.prescription),
        ("notes", f.note),
        ("allergies", f.allergy),
        ("problems", f.problem),
    ] {
        denied(
            &f.app,
            &token,
            Method::GET,
            format!("/api/v2/clinical/{collection}/{id}"),
            Value::Null,
        )
        .await;
    }
    denied(
        &f.app,
        &token,
        Method::PATCH,
        format!("/api/v2/clinical/prescriptions/{}", f.prescription),
        json!({"status":"stopped"}),
    )
    .await;
    denied(
        &f.app,
        &token,
        Method::POST,
        format!("/api/v2/patients/{}/clinical/allergies", f.patient),
        json!({"substance":"SYNTHETIC-PROTECTED-NOT-SAVED","severity":"mild"}),
    )
    .await;
    denied(
        &f.app,
        &token,
        Method::POST,
        format!("/api/v2/clinical/notes/{}/versions", f.note),
        json!({"body":"SYNTHETIC-PROTECTED-NOT-SAVED"}),
    )
    .await;
    // The original source and allergy count remain unchanged after denied writes.
    let pool = f.app.db_pool().await;
    let status: String = sqlx::query_scalar("SELECT status FROM prescriptions WHERE id=$1")
        .bind(f.prescription)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(status, "active");
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM patient_allergies WHERE patient_id=$1")
            .bind(f.patient)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(count, before_allergies);
    let version: i64 = sqlx::query_scalar("SELECT version FROM clinical_notes WHERE id=$1")
        .bind(f.note)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(version, 1);
    denied(
        &f.app,
        &token,
        Method::GET,
        format!("/api/v2/patients/{}/chronicle", f.patient),
        Value::Null,
    )
    .await;
}

#[tokio::test]
async fn summary_visibility_allows_lean_reads_but_not_full_notes_history_or_writes() {
    let f = fixture().await;
    let token = set_visibility(&f.app, Some(PatientDataVisibility::ClinicalSummary)).await;
    for collection in [
        "prescriptions",
        "notes",
        "allergies",
        "problems",
        "chart-entries",
    ] {
        let response = call(
            &f.app,
            &token,
            Method::GET,
            format!("/api/v2/patients/{}/clinical/{collection}", f.patient),
            Value::Null,
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = json_body(response).await;
        assert!(!body.to_string().contains("SYNTHETIC-PROTECTED-NARRATIVE"));
        assert!(!body
            .to_string()
            .contains("SYNTHETIC-PROTECTED-INSTRUCTIONS"));
    }
    denied(
        &f.app,
        &token,
        Method::GET,
        format!("/api/v2/clinical/notes/{}", f.note),
        Value::Null,
    )
    .await;
    denied(
        &f.app,
        &token,
        Method::GET,
        format!("/api/v2/clinical/notes/{}/versions", f.note),
        Value::Null,
    )
    .await;
    denied(
        &f.app,
        &token,
        Method::GET,
        format!("/api/v2/clinical/prescriptions/{}", f.prescription),
        Value::Null,
    )
    .await;
    denied(
        &f.app,
        &token,
        Method::PATCH,
        format!("/api/v2/clinical/prescriptions/{}", f.prescription),
        json!({"status":"stopped"}),
    )
    .await;
    denied(&f.app,&token,Method::POST,format!("/api/v2/patients/{}/clinical/notes",f.patient),json!({"note_type":"doctor_note","title":"Synthetic denied note","body":"SYNTHETIC-PROTECTED-NOT-SAVED"})).await;
    let response = call(
        &f.app,
        &token,
        Method::GET,
        format!("/api/v2/patients/{}/chronicle", f.patient),
        Value::Null,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let summary = json_body(response).await;
    assert_eq!(
        summary["data"]["permissions"]["can_view_full_clinical"],
        false
    );
    assert_eq!(summary["data"]["permissions"]["can_add_note"], false);
    assert_eq!(summary["data"]["permissions"]["can_record_vitals"], false);
    assert_eq!(summary["data"]["permissions"]["can_prescribe"], false);
    assert!(!summary
        .to_string()
        .contains("SYNTHETIC-PROTECTED-NARRATIVE"));
    assert!(!summary
        .to_string()
        .contains("SYNTHETIC-PROTECTED-INSTRUCTIONS"));
    denied(
        &f.app,
        &token,
        Method::GET,
        format!(
            "/api/v2/patients/{}/chronicle/ward-rounds/current",
            f.patient
        ),
        Value::Null,
    )
    .await;
    let token = set_visibility(&f.app, Some(PatientDataVisibility::FullClinical)).await;
    let full = call(
        &f.app,
        &token,
        Method::GET,
        format!("/api/v2/clinical/notes/{}", f.note),
        Value::Null,
    )
    .await;
    assert_eq!(full.status(), StatusCode::OK);
    assert_eq!(
        json_body(full).await["data"]["body"],
        "SYNTHETIC-PROTECTED-NARRATIVE"
    );
}

#[tokio::test]
async fn purpose_specific_context_requires_its_data_class_and_feature_without_granting_full_record()
{
    let f = fixture().await;
    let full_token = set_visibility(&f.app, Some(PatientDataVisibility::FullClinical)).await;
    let tests = call(
        &f.app,
        &full_token,
        Method::GET,
        "/api/v2/laboratory/test-catalog?limit=1",
        Value::Null,
    )
    .await;
    assert_eq!(tests.status(), StatusCode::OK);
    let test_id = json_body(tests).await["data"][0]["id"].clone();
    let order = saved(
        &f.app,
        &full_token,
        "/api/v2/laboratory/orders".into(),
        json!({"patient_id": f.patient,"test_ids":[test_id],"priority":"routine"}),
    )
    .await;
    let laboratory_order = order["id"].as_str().unwrap();
    let pharmacy = format!("/api/v2/patients/{}/clinical/pharmacy-context", f.patient);
    let laboratory = format!("/api/v2/laboratory/orders/{laboratory_order}/clinical-context");
    let order_detail = format!("/api/v2/laboratory/orders/{laboratory_order}");
    saved(
        &f.app,
        &full_token,
        "/api/v2/clinical/problem-links".into(),
        json!({"problem_id":f.problem,"lab_order_id":laboratory_order}),
    )
    .await;
    let linked = call(&f.app, &full_token, Method::GET, &laboratory, Value::Null).await;
    assert_eq!(linked.status(), StatusCode::OK);
    assert!(
        json_body(linked).await["data"]["linked_problems"][0]["label"]
            == "SYNTHETIC-PROTECTED-PROBLEM"
    );
    let token = set_visibility(&f.app, None).await;
    denied(&f.app, &token, Method::GET, pharmacy.clone(), Value::Null).await;
    denied(&f.app, &token, Method::GET, laboratory.clone(), Value::Null).await;
    for (visibility, allowed, other) in [
        (
            PatientDataVisibility::Prescription,
            pharmacy.clone(),
            laboratory.clone(),
        ),
        (
            PatientDataVisibility::Laboratory,
            order_detail,
            pharmacy.clone(),
        ),
    ] {
        let token = set_visibility(&f.app, Some(visibility)).await;
        let response = call(&f.app, &token, Method::GET, allowed, Value::Null).await;
        assert_eq!(response.status(), StatusCode::OK);
        if visibility == PatientDataVisibility::Laboratory {
            let detail = json_body(response).await;
            assert!(detail["data"]["patient_context"].is_object());
            assert!(!detail.to_string().contains("SYNTHETIC-PROTECTED-PROBLEM"));
            denied(&f.app, &token, Method::GET, laboratory.clone(), Value::Null).await;
        }
        denied(&f.app, &token, Method::GET, other, Value::Null).await;
        denied(
            &f.app,
            &token,
            Method::GET,
            format!("/api/v2/clinical/notes/{}", f.note),
            Value::Null,
        )
        .await;
        denied(
            &f.app,
            &token,
            Method::GET,
            format!("/api/v2/patients/{}/clinical/prescriptions", f.patient),
            Value::Null,
        )
        .await;
    }
    let owner = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    sqlx::query("DELETE FROM user_features WHERE user_id=$1 AND feature_key='pharmacy'")
        .bind(owner)
        .execute(&f.app.db_pool().await)
        .await
        .unwrap();
    let token = set_visibility(&f.app, Some(PatientDataVisibility::FullClinical)).await;
    denied(&f.app, &token, Method::GET, pharmacy, Value::Null).await;
    sqlx::query("DELETE FROM user_permissions WHERE user_id=$1 AND permission_code='clinical_documentation.view'")
        .bind(owner)
        .execute(&f.app.db_pool().await)
        .await
        .unwrap();
    let token = set_visibility(&f.app, Some(PatientDataVisibility::FullClinical)).await;
    denied(&f.app, &token, Method::GET, laboratory, Value::Null).await;
}

#[tokio::test]
async fn chronicle_vitals_action_uses_nursing_authority_independently_of_note_authority() {
    let f = fixture().await;
    let owner = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let pool = f.app.db_pool().await;
    sqlx::query("DELETE FROM user_permissions WHERE user_id=$1 AND permission_code='clinical_documentation.manage'")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    let token = set_visibility(&f.app, Some(PatientDataVisibility::FullClinical)).await;
    let response = call(
        &f.app,
        &token,
        Method::GET,
        format!("/api/v2/patients/{}/chronicle", f.patient),
        Value::Null,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let body = json_body(response).await;
    let permissions = &body["data"]["permissions"];
    assert_eq!(permissions["can_view_full_clinical"], true);
    assert_eq!(permissions["can_record_vitals"], true);
    assert_eq!(permissions["can_add_note"], false);
    assert_eq!(permissions["can_prescribe"], false);

    sqlx::query(
        "DELETE FROM user_permissions WHERE user_id=$1 AND permission_code='nursing.task.manage'",
    )
    .bind(owner)
    .execute(&pool)
    .await
    .unwrap();
    let token = set_visibility(&f.app, Some(PatientDataVisibility::FullClinical)).await;
    let response = call(
        &f.app,
        &token,
        Method::GET,
        format!("/api/v2/patients/{}/chronicle", f.patient),
        Value::Null,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        json_body(response).await["data"]["permissions"]["can_record_vitals"],
        false
    );
}

#[tokio::test]
async fn patient_visibility_is_not_required_to_manage_nonpatient_template_configuration() {
    let app = app().await;
    let token = set_visibility(&app, None).await;
    let payload = json!({"client_request_id":Uuid::new_v4(),"title":"Synthetic configuration","note_type":"doctor_note","body_template":"Synthetic configurable template","is_active":true});
    let template = saved(
        &app,
        &token,
        "/api/v2/clinical/note-templates/record".into(),
        payload,
    )
    .await;
    let id = template["template"]["id"].as_str().unwrap();
    let response = call(
        &app,
        &token,
        Method::GET,
        format!("/api/v2/clinical/note-templates/{id}"),
        Value::Null,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let response=call(&app,&token,Method::POST,format!("/api/v2/clinical/note-templates/{id}/changes"),json!({"client_request_id":Uuid::new_v4(),"expected_version":1,"title":"Synthetic reviewed configuration","note_type":"doctor_note","body_template":"Synthetic configurable template","is_active":true,"change_summary":"Synthetic change"})).await;
    assert_eq!(response.status(), StatusCode::OK);
    let response=call(&app,&token,Method::POST,format!("/api/v2/clinical/note-templates/{id}/changes"),json!({"client_request_id":Uuid::new_v4(),"expected_version":2,"title":"Synthetic reviewed configuration","note_type":"doctor_note","body_template":"Synthetic configurable template","is_active":false,"change_summary":"Synthetic retirement"})).await;
    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn chronicle_amendment_links_cross_pages_and_withhold_text_after_scope_loss() {
    let f = fixture().await;
    let token = set_visibility(&f.app, Some(PatientDataVisibility::FullClinical)).await;
    for version in 1..=2 {
        saved(&f.app,&token,format!("/api/v2/clinical/notes/{}/amendments",f.note),
            json!({"client_request_id":Uuid::new_v4(),"expected_version":version,"reason":"Synthetic protected reason","body":format!("Synthetic protected narrative {version}")})).await;
    }
    let base = format!("/api/v2/patients/{}/chronicle", f.patient);
    let mut next = format!("{base}?type=notes&limit=1");
    let mut expected_id = None;
    for version in [3, 2, 1] {
        let response = call(&f.app, &token, Method::GET, &next, Value::Null).await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = json_body(response).await;
        let page = if version == 3 {
            &body["data"]["timeline"]
        } else {
            &body
        };
        let row = &page["data"][0];
        assert_eq!(row["data"]["note_id"], json!(f.note));
        assert!(row["data"].get("body").is_none());
        if version > 1 {
            assert_eq!(row["type"], "note_amendment");
            assert_eq!(row["data"]["version"], version);
            assert_eq!(row["data"]["edit_reason"], "Synthetic protected reason");
            if let Some(id) = expected_id {
                assert_eq!(row["id"], id);
            }
            expected_id = Some(row["data"]["previous_version_id"].clone());
            let cursor = page["page"]["next_cursor"].as_str().unwrap();
            next = format!("{base}/timeline?type=notes&limit=1&cursor={cursor}");
        } else {
            assert_eq!(row["id"], json!(f.note));
            assert!(row["data"]["preview"].is_string());
            assert!(!row.to_string().contains("Synthetic protected narrative 2"));
        }
    }

    let summary = set_visibility(&f.app, Some(PatientDataVisibility::ClinicalSummary)).await;
    for path in [base.clone(), format!("{base}/timeline")] {
        let response = call(&f.app, &summary, Method::GET, path, Value::Null).await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = json_body(response).await.to_string();
        for protected in [
            "Synthetic protected",
            "edit_reason",
            "previous_version_id",
            "preview",
        ] {
            assert!(!body.contains(protected));
        }
    }
    let denied_token = set_visibility(&f.app, None).await;
    denied(
        &f.app,
        &denied_token,
        Method::GET,
        format!("{base}/timeline"),
        Value::Null,
    )
    .await;
}

#[tokio::test]
async fn observation_rounds_are_atomic_server_owned_and_visible_in_chronicle() {
    let app = app().await;
    let token = set_visibility(&app, Some(PatientDataVisibility::FullClinical)).await;
    let pool = app.db_pool().await;
    let patient: Uuid = sqlx::query_scalar("SELECT id FROM patients WHERE facility_id=$1 LIMIT 1")
        .bind(app.state().facility_id())
        .fetch_one(&pool)
        .await
        .unwrap();
    let prefix = format!("/api/v2/patients/{patient}");
    let path = format!("{prefix}/clinical/observation-rounds");
    let when = Utc::now() + chrono::Duration::days(1);
    let pulse = json!({"entry_type":"pulse","value":"78","unit":"bpm"});
    let temp = json!({"entry_type":"temperature","value":"37","unit":"C"});
    let payload = json!({"measured_at":when,"readings":[pulse,temp]});
    let count = || {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM chart_entries WHERE patient_id=$1 AND measured_at=$2",
        )
        .bind(patient)
        .bind(when)
        .fetch_one(&pool)
    };
    let before = count().await.unwrap();
    for readings in [
        json!([]),
        json!([pulse, pulse]),
        json!([pulse,{"entry_type":"weight","value":" "}]),
    ] {
        let bad = call(
            &app,
            &token,
            Method::POST,
            &path,
            json!({"measured_at":when,"readings":readings}),
        )
        .await;
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
    }
    let mut injected = payload.clone();
    injected["observation_round_id"] = json!(Uuid::new_v4());
    assert!(call(&app, &token, Method::POST, &path, injected)
        .await
        .status()
        .is_client_error());
    assert_eq!(count().await.unwrap(), before);

    let first = saved(&app, &token, path.clone(), payload.clone()).await;
    let second = saved(&app, &token, path.clone(), payload.clone()).await;
    for receipt in [&first, &second] {
        let rows = receipt.as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows[0]["id"] != rows[1]["id"]);
        assert!(rows[0]["observation_round_id"]
            .as_str()
            .is_some_and(|id| Uuid::parse_str(id).is_ok()));
        assert!(rows[0]["observation_round_id"] == rows[1]["observation_round_id"]);
    }
    assert!(first[0]["observation_round_id"] != second[0]["observation_round_id"]);
    assert_eq!(count().await.unwrap(), before + 4);
    let scalar = saved(
        &app,
        &token,
        format!("{prefix}/clinical/chart-entries"),
        json!({"measured_at":when,"entry_type":"weight","value":"70","unit":"kg"}),
    )
    .await;
    assert!(scalar["observation_round_id"].is_string());
    let expected: Vec<_> = first
        .as_array()
        .unwrap()
        .iter()
        .chain(second.as_array().unwrap())
        .chain([&scalar])
        .collect();
    for suffix in [
        "/clinical/chart-entries?limit=20",
        "/chronicle?limit=20",
        "/chronicle/timeline?type=vitals&limit=20",
    ] {
        let response = call(
            &app,
            &token,
            Method::GET,
            format!("{prefix}{suffix}"),
            Value::Null,
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = json_body(response).await;
        let data = &body["data"];
        let rows = if data.is_array() {
            data
        } else {
            &data["summaries"]["vitals"]
        };
        for written in &expected {
            let found = rows
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["id"] == written["id"])
                .expect("reading retained");
            assert!(
                found.get("data").unwrap_or(found)["observation_round_id"]
                    == written["observation_round_id"]
            );
        }
    }
    let restricted = set_visibility(&app, Some(PatientDataVisibility::ClinicalSummary)).await;
    denied(&app, &restricted, Method::POST, path, payload).await;
    assert_eq!(count().await.unwrap(), before + 5);
}
