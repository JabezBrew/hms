use super::*;

#[tokio::test]
async fn consent_grants_are_patient_access_scoped_and_revocable() {
    let app = app().await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;
    let auth_header = format!("Bearer {access_token}");

    let patient_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("patient list succeeds");
    assert_eq!(patient_response.status(), StatusCode::OK);
    let patient_body = json_body(patient_response).await;
    let patient_id = patient_body["data"][0]["id"]
        .as_str()
        .expect("patient id exists")
        .to_owned();

    let expired_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/consents")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "scope": "referral_coordination",
                        "purpose": "Specialist referral coordination",
                        "expires_at": Utc::now() - Duration::hours(1)
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("expired consent request completes");
    assert_eq!(expired_response.status(), StatusCode::BAD_REQUEST);
    let expired_body = json_body(expired_response).await;
    assert_eq!(expired_body["error"]["code"], "invalid_request");
    assert_eq!(
        expired_body["error"]["details"]["expires_at"][0],
        "Expiration must be in the future."
    );

    for field in [
        "target_facility_code",
        "source_facility_code",
        "patient_identity_id",
    ] {
        let mut payload = json!({
            "patient_id": patient_id,
            "scope": "referral_coordination",
            "purpose": "Synthetic request"
        });
        payload[field] = json!("synthetic-unsupported-field");
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/v2/consents")
                    .header(AUTHORIZATION, auth_header.clone())
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .expect("request builds"),
            )
            .await
            .expect("unsupported consent request completes");
        let body = assert_json_status(response, StatusCode::BAD_REQUEST).await;
        assert_eq!(body["error"]["code"], "invalid_request");
        assert_eq!(body["error"]["message"], "Request is invalid.");
    }

    let pool = app.db_pool().await;
    let rejected_writes: (i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM consent_grants),
                (SELECT count(*) FROM audit_events WHERE resource_type='consent_grant')",
    )
    .fetch_one(&pool)
    .await
    .expect("inspect the state before the valid consent request");
    assert_eq!(rejected_writes, (0, 0));

    let create_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/consents")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "scope": "referral_coordination",
                        "purpose": "Specialist referral coordination",
                        "expires_at": Utc::now() + Duration::days(1)
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("consent create succeeds");
    assert_eq!(create_response.status(), StatusCode::OK);
    let create_body = json_body(create_response).await;
    assert_eq!(create_body["data"]["status"], "active");
    assert_eq!(create_body["data"]["scope"], "referral_coordination");
    let consent_id = create_body["data"]["id"]
        .as_str()
        .expect("consent id exists");

    let revoke_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/consents/{consent_id}/revoke"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("consent revoke succeeds");
    assert_eq!(revoke_response.status(), StatusCode::OK);
    let revoke_body = json_body(revoke_response).await;
    assert_eq!(revoke_body["data"]["status"], "revoked");
    assert!(revoke_body["data"]["revoked_at"].is_string());

    let elapsed_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO consent_grants (id, facility_id, patient_id, scope, purpose, status, expires_at, created_by_user_id)
         SELECT $1, facility_id, patient_id, scope, purpose, 'active', clock_timestamp() - INTERVAL '1 minute', created_by_user_id
         FROM consent_grants WHERE id=$2",
    )
    .bind(elapsed_id)
    .bind(Uuid::parse_str(consent_id).expect("consent UUID"))
    .execute(&pool)
    .await
    .expect("retain an active record with an elapsed expiry from the older producer");

    let list_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/consents?limit=2")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("consent list succeeds");
    assert_eq!(list_response.status(), StatusCode::OK);
    let list_body = json_body(list_response).await;
    assert_eq!(list_body["page"]["limit"], 2);
    let elapsed = list_body["data"]
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["id"] == json!(elapsed_id)))
        .expect("list contains the elapsed grant");
    assert_eq!(elapsed["status"], "expired");
    assert!(elapsed["revoked_at"].is_null());

    let elapsed_revoke = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/consents/{elapsed_id}/revoke"))
                .header(AUTHORIZATION, auth_header)
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("elapsed revoke request completes");
    let elapsed_body = assert_json_status(elapsed_revoke, StatusCode::OK).await;
    assert_eq!(elapsed_body["data"]["status"], "expired");
    assert!(elapsed_body["data"]["revoked_at"].is_null());
    let revoked_events: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_events WHERE resource_id=$1 AND event_type='consent.revoked'",
    )
    .bind(elapsed_id)
    .fetch_one(&pool)
    .await
    .expect("check audit evidence");
    assert_eq!(revoked_events, 0);

    let (limited_token, _, _) = login(app.clone(), "limited@hms.local").await;
    let denied = app
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/consents?limit=1")
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("consent denial succeeds");
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn patient_consent_commands_keep_their_original_scoped_result() {
    let app = app().await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let pool = app.db_pool().await;
    let patients: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM patients WHERE facility_id = $1 ORDER BY id LIMIT 2")
            .bind(app.state().facility_id())
            .fetch_all(&pool)
            .await
            .expect("load two synthetic patient identifiers");
    let [patient, other_patient] = <[Uuid; 2]>::try_from(patients).expect("two synthetic patients");
    let path = format!("/api/v2/patients/{patient}/chronicle/consents");
    let other_path = format!("/api/v2/patients/{other_patient}/chronicle/consents");
    let grant_request = Uuid::new_v4();
    let reviewed = json!({
        "request_id": grant_request,
        "scope": "internal_care_team",
        "purpose": "Synthetic consent review"
    });
    let original = assert_json_status(
        api_post_json(app.clone(), &owner, &path, reviewed.clone()).await,
        StatusCode::OK,
    )
    .await;
    let grant = &original["data"]["grant"];
    let grant_id: Uuid = serde_json::from_value(grant["id"].clone()).expect("grant id");
    assert_eq!(original["data"]["request_id"], json!(grant_request));
    assert_eq!(original["data"]["kind"], "grant");
    assert_eq!(original["data"]["applied"], true);
    assert_eq!(grant["status"], "active");
    assert_eq!(grant.as_object().expect("grant projection").len(), 7);
    assert!(grant.get("patient_id").is_none());
    assert!(grant.get("patient_code").is_none());
    assert!(grant.get("patient_display_name").is_none());

    let other_list = assert_json_status(
        api_get(app.clone(), &owner, &other_path).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(other_list["data"], json!([]));
    let request_path = format!("{path}/requests/{grant_request}");
    let other_receipt = assert_json_status(
        api_get(
            app.clone(),
            &owner,
            format!("{other_path}/requests/{grant_request}"),
        )
        .await,
        StatusCode::NOT_FOUND,
    )
    .await;
    assert_eq!(other_receipt["error"]["code"], "consent_receipt_not_found");
    let unknown_revoke = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            format!("{other_path}/{grant_id}/revoke"),
            json!({"request_id": Uuid::new_v4()}),
        )
        .await,
        StatusCode::NOT_FOUND,
    )
    .await;
    assert_eq!(unknown_revoke["error"]["code"], "consent_not_found");

    let revoke_path = format!("{path}/{grant_id}/revoke");
    let revoke_request = Uuid::new_v4();
    let revoke_body = json!({"request_id": revoke_request});
    let revoked = assert_json_status(
        api_post_json(app.clone(), &owner, &revoke_path, revoke_body.clone()).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(revoked["data"]["kind"], "revoke");
    assert_eq!(revoked["data"]["applied"], true);
    assert_eq!(revoked["data"]["grant"]["status"], "revoked");
    assert!(revoked["data"]["grant"]["revoked_at"].is_string());

    let recovered = assert_json_status(
        api_get(app.clone(), &owner, &request_path).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(recovered, original);
    let replayed = assert_json_status(
        api_post_json(app.clone(), &owner, &path, reviewed.clone()).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(replayed, original);
    let replayed_revoke = assert_json_status(
        api_post_json(app.clone(), &owner, &revoke_path, revoke_body).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(replayed_revoke, revoked);
    let noop = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            &revoke_path,
            json!({"request_id": Uuid::new_v4()}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(noop["data"]["applied"], false);
    assert_eq!(noop["data"]["grant"], revoked["data"]["grant"]);

    let mut changed = reviewed.clone();
    changed["purpose"] = json!("Changed synthetic consent review");
    for (target_path, payload) in [(&path, changed), (&other_path, reviewed)] {
        let conflict = assert_json_status(
            api_post_json(app.clone(), &owner, target_path, payload).await,
            StatusCode::CONFLICT,
        )
        .await;
        assert_eq!(conflict["error"]["code"], "consent_request_reused");
        assert!(conflict.get("data").is_none());
    }

    let current =
        assert_json_status(api_get(app.clone(), &owner, &path).await, StatusCode::OK).await;
    assert_eq!(current["data"], json!([revoked["data"]["grant"].clone()]));
    let audit_and_commands: (i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM audit_events WHERE resource_type = 'consent_grant'),
                (SELECT count(*) FROM patient_consent_commands)",
    )
    .fetch_one(&pool)
    .await
    .expect("verify audit and command evidence");
    assert_eq!(audit_and_commands, (2, 3));
    assert!(
        sqlx::query("UPDATE patient_consent_commands SET receipt = receipt")
            .execute(&pool)
            .await
            .is_err()
    );

    let elapsed_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO consent_grants
           (id, facility_id, patient_id, scope, purpose, status, expires_at, created_by_user_id)
         SELECT $1, facility_id, patient_id, scope, 'Synthetic elapsed grant', 'active',
                clock_timestamp() - INTERVAL '1 minute', created_by_user_id
         FROM consent_grants WHERE id = $2",
    )
    .bind(elapsed_id)
    .bind(grant_id)
    .execute(&pool)
    .await
    .expect("retain a synthetic legacy grant with elapsed expiry");
    let first = assert_json_status(
        api_get(app.clone(), &owner, format!("{path}?limit=1")).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(first["data"][0]["id"], json!(elapsed_id));
    assert_eq!(first["data"][0]["status"], "expired");
    let next_cursor = first["page"]["next_cursor"].as_str().expect("second page");
    let second = assert_json_status(
        api_get(
            app.clone(),
            &owner,
            format!("{path}?limit=1&cursor={next_cursor}"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(second["data"][0]["id"], json!(grant_id));
    assert_eq!(second["page"]["has_next"], false);
    let expired_noop = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            format!("{path}/{elapsed_id}/revoke"),
            json!({"request_id": Uuid::new_v4()}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(expired_noop["data"]["applied"], false);
    assert_eq!(expired_noop["data"]["grant"], first["data"][0]);

    let limited = Actor::login(&app, "limited@hms.local").await;
    assert_eq!(
        api_get(app.clone(), &limited, &path).await.status(),
        StatusCode::FORBIDDEN
    );
    let other_actor = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    grant_test_permission(&app, other_actor, PermissionCode::ConsentManage).await;
    grant_test_permission(&app, other_actor, PermissionCode::PatientDemographicsView).await;
    grant_test_feature(&app, other_actor, FeatureKey::Patients).await;
    grant_test_patient_visibility(&app, other_actor, PatientDataVisibility::Demographics).await;
    enroll_test_passkey(&app, other_actor).await;
    let authorized_other_actor = Actor::login(&app, "limited@hms.local").await;
    let other_actor_receipt = assert_json_status(
        api_get(app, &authorized_other_actor, &request_path).await,
        StatusCode::NOT_FOUND,
    )
    .await;
    assert_eq!(
        other_actor_receipt["error"]["code"],
        "consent_receipt_not_found"
    );
}
