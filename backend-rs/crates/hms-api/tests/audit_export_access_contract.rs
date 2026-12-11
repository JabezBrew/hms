mod support;

use axum::http::header::CACHE_CONTROL;
use axum::response::Response;
use chrono::DateTime;
use support::*;

const EXPORTS: &str = "/api/v2/admin/audit-exports";

async fn successful_data(response: Response) -> Value {
    assert_eq!(response.headers().get(CACHE_CONTROL).unwrap(), "no-store");
    assert_json_status(response, StatusCode::OK).await["data"].clone()
}

async fn download(app: &TestApp, actor: &Actor, request_id: Uuid) -> Response {
    app.clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("{EXPORTS}/{request_id}/download"))
                .header(AUTHORIZATION, actor.bearer())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap()
}

#[tokio::test]
async fn audit_export_returns_a_minimal_snapshot_to_the_original_actor_only() {
    let app = app().await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let peer_id = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    grant_test_permission(&app, peer_id, PermissionCode::AdminAuthorityManage).await;
    grant_test_feature(&app, peer_id, FeatureKey::Admin).await;
    enroll_test_passkey(&app, owner_id).await;
    enroll_test_passkey(&app, peer_id).await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let peer = Actor::login(&app, "limited@hms.local").await;

    let foreign_facility = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO facilities (id, code, name, deployment_profile)
         VALUES ($1, 'AUDIT-EXPORT-PEER', 'Synthetic export facility', 'hospital')",
    )
    .bind(foreign_facility)
    .execute(&pool)
    .await
    .unwrap();
    let occurred_at: DateTime<Utc> = sqlx::query_scalar(
        "SELECT date_trunc('day', clock_timestamp(), 'UTC') - interval '12 hours'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO audit_events
             (id, facility_id, actor_user_id, request_id, event_type, resource_type,
              resource_id, metadata, occurred_at)
         VALUES
             (gen_random_uuid(), $1, $2, 'synthetic-correlation',
              'admin.staff.created', 'staff', $3, '{\"fixture\":\"omit me\"}', $4),
             (gen_random_uuid(), $1, $2, NULL,
              'clinical.note.recorded', 'clinical_note', NULL, '{}', $4),
             (gen_random_uuid(), $5, NULL, NULL,
              'admin.staff.updated', 'staff', NULL, '{}', $4)",
    )
    .bind(facility)
    .bind(owner_id)
    .bind(Uuid::new_v4())
    .bind(occurred_at)
    .bind(foreign_facility)
    .execute(&pool)
    .await
    .unwrap();

    let day = occurred_at.date_naive();
    let request_id = Uuid::new_v4();
    let input = json!({"request_id": request_id, "start_date": day, "end_date": day});
    let receipt_path = format!("{EXPORTS}/{request_id}");
    let receipt =
        successful_data(api_post_json(app.clone(), &owner, EXPORTS, input.clone()).await).await;
    assert_eq!(receipt.as_object().unwrap().len(), 6);
    assert_eq!(receipt["request_id"], json!(request_id));
    assert_eq!(receipt["start_date"], json!(day));
    assert_eq!(receipt["end_date"], json!(day));
    assert_eq!(receipt["event_count"], 1);
    let decode_time =
        |field: &str| serde_json::from_value::<DateTime<Utc>>(receipt[field].clone()).unwrap();
    let prepared_at = decode_time("prepared_at");
    assert!(prepared_at > occurred_at);
    assert_eq!(
        decode_time("expires_at") - prepared_at,
        Duration::minutes(15)
    );

    // The peer can prepare their own export with the same privilege and real passkey proof.
    let peer_request = json!({"request_id": Uuid::new_v4(), "start_date": day, "end_date": day});
    successful_data(api_post_json(app.clone(), &peer, EXPORTS, peer_request).await).await;
    for response in [
        api_get(app.clone(), &peer, &receipt_path).await,
        download(&app, &peer, request_id).await,
    ] {
        let body = assert_json_status(response, StatusCode::NOT_FOUND).await;
        assert_eq!(body["error"]["code"], "audit_export_unavailable");
        assert!(body.get("data").is_none());
    }

    // A late-arriving source record belongs to the same dates but cannot change this snapshot.
    sqlx::query(
        "INSERT INTO audit_events (id, facility_id, event_type, resource_type, occurred_at)
         VALUES (gen_random_uuid(), $1, 'admin.staff.updated', 'staff', $2)",
    )
    .bind(facility)
    .bind(occurred_at)
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(
        successful_data(api_post_json(app.clone(), &owner, EXPORTS, input.clone()).await).await,
        receipt
    );
    let mut different_dates = input;
    different_dates["start_date"] = json!(day.pred_opt().unwrap());
    let conflict = assert_json_status(
        api_post_json(app.clone(), &owner, EXPORTS, different_dates).await,
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(conflict["error"]["code"], "audit_export_request_conflict");
    assert_eq!(
        successful_data(api_get(app.clone(), &owner, &receipt_path).await).await,
        receipt
    );
    assert_eq!(
        successful_data(download(&app, &owner, request_id).await).await,
        json!({
            "receipt": receipt,
            "events": [{"occurred_at": occurred_at, "event_type": "admin.staff.created"}]
        })
    );
    let events: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT actor_user_id, event_type FROM audit_events
         WHERE facility_id=$1 AND resource_type='audit_export' AND resource_id=$2
         ORDER BY event_type",
    )
    .bind(facility)
    .bind(request_id)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        events,
        [
            (owner_id, "admin.audit_export.downloaded".to_owned()),
            (owner_id, "admin.audit_export.prepared".to_owned()),
        ]
    );
}
