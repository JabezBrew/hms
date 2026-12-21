use super::*;
use axum::http::header::CACHE_CONTROL;
use axum::response::Response;

async fn patient_id(app: &TestApp) -> Uuid {
    sqlx::query_scalar("SELECT id FROM patients WHERE facility_id = $1 ORDER BY id LIMIT 1")
        .bind(app.state().facility_id())
        .fetch_one(&app.db_pool().await)
        .await
        .expect("synthetic patient exists")
}

async fn call(
    app: &TestApp,
    actor: &Actor,
    method: Method,
    path: &str,
    input: Option<Value>,
) -> Response {
    app.clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header(AUTHORIZATION, actor.bearer())
                .header("content-type", "application/json")
                .body(input.map_or_else(Body::empty, |data| Body::from(data.to_string())))
                .expect("synthetic request builds"),
        )
        .await
        .expect("contact request completes")
}

#[tokio::test]
async fn versioned_contact_details_patch_keeps_omissions_and_audits_only_changed_fields() {
    let app = app().await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let patient = patient_id(&app).await;
    let path = format!("/api/v2/patients/{patient}/contact-details");
    let before = call(&app, &owner, Method::GET, &path, None).await;
    assert_eq!(before.headers().get(CACHE_CONTROL).unwrap(), "no-store");
    let before = assert_json_status(before, StatusCode::OK).await;
    assert_eq!(before["data"]["patient_id"], json!(patient));
    assert!(before["data"]["version"].is_null());
    assert!(before["data"]["address_line1"].is_null());

    let written = call(
        &app,
        &owner,
        Method::PATCH,
        &path,
        Some(json!({
            "expected_version": null,
            "email": "synthetic-contact@example.invalid",
            "phone_number": "  +233 00 000 0000  ",
            "address_line1": "Synthetic address",
            "emergency_contact_name": "Synthetic contact",
            "emergency_contact_relationship": "Sibling"
        })),
    )
    .await;
    assert_eq!(written.headers().get(CACHE_CONTROL).unwrap(), "no-store");
    let written = assert_json_status(written, StatusCode::OK).await;
    let version = written["data"]["version"].clone();
    assert!(version.is_string());
    assert_eq!(written["data"]["phone_number"], "+233 00 000 0000");

    let no_change = call(
        &app,
        &owner,
        Method::PATCH,
        &path,
        Some(json!({ "expected_version": version, "phone_number": "+233 00 000 0000" })),
    )
    .await;
    assert_eq!(assert_json_status(no_change, StatusCode::OK).await, written);

    let obsolete = call(
        &app,
        &owner,
        Method::PATCH,
        &path,
        Some(json!({ "expected_version": null, "city": "Synthetic obsolete" })),
    )
    .await;
    assert_eq!(
        assert_json_status(obsolete, StatusCode::CONFLICT).await["error"]["code"],
        "patient_contact_version_conflict"
    );

    let invalid = call(
        &app, &owner, Method::PATCH, &path,
        Some(json!({ "expected_version": version, "city": "Synthetic partial", "phone_number": "12\n34" })),
    ).await;
    let invalid = assert_json_status(invalid, StatusCode::BAD_REQUEST).await;
    assert!(invalid["error"]["details"]["phone_number"].is_array());
    for field in ["phone_number", "emergency_contact_phone"] {
        let invalid = call(
            &app,
            &owner,
            Method::PATCH,
            &path,
            Some(json!({ "expected_version": version, (field): "abc" })),
        )
        .await;
        let invalid = assert_json_status(invalid, StatusCode::BAD_REQUEST).await;
        assert!(invalid["error"]["details"][field].is_array());
    }
    let missing_version = call(
        &app,
        &owner,
        Method::PATCH,
        &path,
        Some(json!({ "phone_number": null })),
    )
    .await;
    assert_json_status(missing_version, StatusCode::BAD_REQUEST).await;
    let unrelated = call(
        &app,
        &owner,
        Method::PATCH,
        &path,
        Some(json!({ "expected_version": version, "first_name": "Synthetic unrelated" })),
    )
    .await;
    assert_json_status(unrelated, StatusCode::BAD_REQUEST).await;

    let cleared = call(
        &app,
        &owner,
        Method::PATCH,
        &path,
        Some(json!({ "expected_version": version, "phone_number": null, "address_line1": "   " })),
    )
    .await;
    let cleared = assert_json_status(cleared, StatusCode::OK).await;
    assert_ne!(cleared["data"]["version"], version);
    assert!(cleared["data"]["phone_number"].is_null());
    assert!(cleared["data"]["address_line1"].is_null());
    assert!(cleared["data"]["city"].is_null());
    assert_eq!(
        cleared["data"]["emergency_contact_name"],
        "Synthetic contact"
    );
    assert_eq!(
        assert_json_status(
            call(&app, &owner, Method::GET, &path, None).await,
            StatusCode::OK
        )
        .await,
        cleared
    );

    let pool = app.db_pool().await;
    let audits: Vec<Value> = sqlx::query_scalar(
        "SELECT metadata FROM audit_events
         WHERE resource_id = $1 AND event_type = 'patient.contact_details.updated'
         ORDER BY occurred_at",
    )
    .bind(patient)
    .fetch_all(&pool)
    .await
    .expect("contact audits can be inspected");
    assert_eq!(
        audits,
        vec![
            json!({"changed_fields": ["email", "phone_number", "address_line1", "emergency_contact_name", "emergency_contact_relationship"]}),
            json!({"changed_fields": ["phone_number", "address_line1"]}),
        ]
    );

    let ordinary = call(
        &app,
        &owner,
        Method::GET,
        &format!("/api/v2/patients/{patient}"),
        None,
    )
    .await;
    let ordinary = assert_json_status(ordinary, StatusCode::OK).await;
    assert!(ordinary["data"].get("email").is_none());
    assert!(ordinary["data"].get("emergency_contact_name").is_none());
    let registry = call(
        &app,
        &owner,
        Method::GET,
        &format!("/api/v2/patients?patient_id={patient}"),
        None,
    )
    .await;
    let registry = assert_json_status(registry, StatusCode::OK).await;
    assert!(registry["data"][0].is_object());
    assert!(registry["data"][0].get("email").is_none());
    assert!(registry["data"][0].get("emergency_contact_name").is_none());

    sqlx::raw_sql(
        "CREATE FUNCTION refuse_synthetic_contact_audit() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN
            IF NEW.event_type = 'patient.contact_details.updated' THEN
                RAISE EXCEPTION 'synthetic contact audit failure';
            END IF;
            RETURN NEW;
         END;
         $$;
         CREATE TRIGGER refuse_synthetic_contact_audit BEFORE INSERT ON audit_events
             FOR EACH ROW EXECUTE FUNCTION refuse_synthetic_contact_audit()",
    )
    .execute(&pool)
    .await
    .unwrap();
    let failure = call(
        &app,
        &owner,
        Method::PATCH,
        &path,
        Some(
            json!({ "expected_version": cleared["data"]["version"], "city": "Synthetic rollback" }),
        ),
    )
    .await;
    assert_eq!(
        assert_json_status(failure, StatusCode::CONFLICT).await["error"]["code"],
        "patient_contact_update_unconfirmed"
    );
    assert_eq!(
        assert_json_status(
            call(&app, &owner, Method::GET, &path, None).await,
            StatusCode::OK
        )
        .await,
        cleared
    );
}

#[tokio::test]
async fn reception_receives_waiting_status_without_triage_acuity() {
    let app = app().await;
    let pool = app.db_pool().await;
    let patient = patient_id(&app).await;
    let id: Uuid = sqlx::query_scalar(
        "WITH intake AS (
            INSERT INTO visits (id,facility_id,patient_id,status)
            VALUES (gen_random_uuid(),$1,$2,'waiting') RETURNING id,facility_id,patient_id
         )
         INSERT INTO triage_queue (id,facility_id,visit_id,patient_id,acuity,status)
         SELECT gen_random_uuid(),facility_id,id,patient_id,'urgent','waiting' FROM intake
         RETURNING visit_id",
    )
    .bind(app.state().facility_id())
    .bind(patient)
    .fetch_one(&pool)
    .await
    .unwrap();
    let limited = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    grant_test_permission(&app, limited, PermissionCode::PatientDemographicsView).await;
    grant_test_patient_visibility(&app, limited, PatientDataVisibility::Demographics).await;
    let path = format!("/api/v2/patients/{patient}/current-contexts");
    for clinical in [false, true] {
        if clinical {
            grant_test_feature(&app, limited, FeatureKey::Encounters).await;
            grant_test_permission(&app, limited, PermissionCode::ClinicalDocumentationView).await;
            grant_test_patient_visibility(&app, limited, PatientDataVisibility::FullClinical).await;
        }
        let viewer = Actor::login(&app, "limited@hms.local").await;
        let body = assert_json_status(
            call(&app, &viewer, Method::GET, &path, None).await,
            StatusCode::OK,
        )
        .await;
        let row = body["data"]["emergency"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["visit_id"] == json!(id))
            .expect("current emergency visit");
        assert_eq!(row["status"], "waiting");
        assert_eq!(row["acuity"].as_str(), clinical.then_some("urgent"));
    }
}

#[tokio::test]
async fn stock_authority_does_not_open_patient_details_or_current_contexts() {
    let app = app().await;
    let pool = app.db_pool().await;
    let patient = patient_id(&app).await;
    let limited = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    grant_test_feature(&app, limited, FeatureKey::Inventory).await;
    grant_test_permission(&app, limited, PermissionCode::InventoryView).await;
    grant_test_permission(&app, limited, PermissionCode::PatientDemographicsView).await;
    grant_test_patient_visibility(&app, limited, PatientDataVisibility::Demographics).await;
    sqlx::query("DELETE FROM user_features WHERE user_id=$1 AND feature_key='patients'")
        .bind(limited)
        .execute(&pool)
        .await
        .unwrap();
    let stock = Actor::login(&app, "limited@hms.local").await;
    assert_json_status(
        call(&app, &stock, Method::GET, "/api/v2/inventory/items", None).await,
        StatusCode::OK,
    )
    .await;
    for suffix in ["", "/current-contexts", "/contact-details", "/chronicle"] {
        let path = format!("/api/v2/patients/{patient}{suffix}");
        assert_forbidden(call(&app, &stock, Method::GET, &path, None).await).await;
    }
}

#[tokio::test]
async fn contact_details_require_current_demographic_visibility_and_stay_facility_scoped() {
    let app = app().await;
    let pool = app.db_pool().await;
    let patient = patient_id(&app).await;
    let path = format!("/api/v2/patients/{patient}/contact-details");
    let limited = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    grant_test_permission(&app, limited, PermissionCode::PatientDemographicsView).await;
    let hidden = Actor::login(&app, "limited@hms.local").await;
    assert_eq!(
        assert_forbidden(call(&app, &hidden, Method::GET, &path, None).await).await["error"]
            ["code"],
        "patient_access_denied"
    );

    grant_test_patient_visibility(&app, limited, PatientDataVisibility::Demographics).await;
    let viewer = Actor::login(&app, "limited@hms.local").await;
    assert_json_status(
        call(&app, &viewer, Method::GET, &path, None).await,
        StatusCode::OK,
    )
    .await;
    let change = json!({ "expected_version": null, "city": "Synthetic city" });
    let denied = call(&app, &viewer, Method::PATCH, &path, Some(change.clone())).await;
    assert_eq!(
        assert_forbidden(denied).await["error"]["code"],
        "permission_denied"
    );

    let foreign_facility: Uuid = sqlx::query_scalar(
        "INSERT INTO facilities (id, code, name, deployment_profile)
         VALUES (gen_random_uuid(), 'CONTACT-FOREIGN', 'Synthetic foreign facility', 'hospital')
         RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let foreign_patient: Uuid = sqlx::query_scalar(
        "INSERT INTO patients (id, facility_id, patient_code, first_name, last_name, date_of_birth,
                               sex, status, record_status, vital_status)
         VALUES (gen_random_uuid(), $1, 'CONTACT-FOREIGN-PT', 'Synthetic', 'Foreign',
                 '2000-01-01', 'female', 'active', 'registered', 'presumed_alive') RETURNING id",
    )
    .bind(foreign_facility)
    .fetch_one(&pool)
    .await
    .unwrap();
    let foreign_contact = format!("/api/v2/patients/{foreign_patient}/contact-details");
    let owner = Actor::login(&app, "owner@hms.local").await;
    assert_json_status(
        call(&app, &owner, Method::GET, &foreign_contact, None).await,
        StatusCode::NOT_FOUND,
    )
    .await;
    assert_json_status(
        call(&app, &owner, Method::PATCH, &foreign_contact, Some(change)).await,
        StatusCode::NOT_FOUND,
    )
    .await;

    let invalid_edge = sqlx::query(
        "INSERT INTO patient_contact_details (patient_id, facility_id, version)
         VALUES ($1, $2, gen_random_uuid())",
    )
    .bind(foreign_patient)
    .bind(app.state().facility_id())
    .execute(&pool)
    .await
    .expect_err("persistence refuses a mismatched facility and patient");
    assert_eq!(
        invalid_edge.as_database_error().unwrap().code().as_deref(),
        Some("23503")
    );
}
