use super::*;

async fn read_lines(app: &TestApp, token: &str, path: &str, body: Option<Value>) -> Value {
    let mut request = Request::builder()
        .uri(path)
        .header(AUTHORIZATION, format!("Bearer {token}"));
    let body = if let Some(body) = body {
        request = request
            .method(Method::POST)
            .header("content-type", "application/json");
        Body::from(body.to_string())
    } else {
        request = request.method(Method::GET);
        Body::empty()
    };
    let response = app
        .clone()
        .oneshot(
            request
                .body(body)
                .expect("retained settlement request builds"),
        )
        .await
        .expect("retained settlement request completes");
    assert_json_status(response, StatusCode::OK).await
}

#[tokio::test]
async fn retained_psp_lines_require_the_exact_local_batch_parent() {
    let app = app().await;
    let pool = app.db_pool().await;
    let local_facility = app.state().facility_id();
    let foreign_facility = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO facilities (id, code, name, deployment_profile)
         SELECT $1, 'psp-test-other', 'Synthetic PSP facility', deployment_profile
         FROM facilities WHERE id=$2",
    )
    .bind(foreign_facility)
    .bind(local_facility)
    .execute(&pool)
    .await
    .expect("create a second synthetic facility");

    let (local_batch, foreign_batch) = (Uuid::new_v4(), Uuid::new_v4());
    sqlx::query("INSERT INTO psp_settlement_batches (id, facility_id) VALUES ($1,$2),($3,$4)")
        .bind(local_batch)
        .bind(local_facility)
        .bind(foreign_batch)
        .bind(foreign_facility)
        .execute(&pool)
        .await
        .expect("retain one PSP settlement batch per facility");

    let (newest, older) = (Uuid::new_v4(), Uuid::new_v4());
    sqlx::query(
        "INSERT INTO psp_settlement_lines (id, facility_id, batch_id, provider_reference, created_at)
         VALUES ($1,$2,$3,'synthetic-newest',now()),
                ($4,$2,$3,'synthetic-older',now()-interval '1 minute'),
                ($5,$2,$6,'synthetic-local-child-foreign-batch',now()),
                ($7,$8,$3,'synthetic-foreign-child-local-batch',now())",
    )
    .bind(newest)
    .bind(local_facility)
    .bind(local_batch)
    .bind(older)
    .bind(Uuid::new_v4())
    .bind(foreign_batch)
    .bind(Uuid::new_v4())
    .bind(foreign_facility)
    .execute(&pool)
    .await
    .expect("retain legitimate rows and both directions of mismatched ownership");

    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let foreign = format!("/api/v2/billing/settlements/{foreign_batch}/lines");
    let rejected = read_lines(&app, &token, &format!("{foreign}?limit=1"), None).await;
    assert_eq!(rejected["data"], json!([]));
    assert_eq!(rejected["page"]["has_next"], false);
    let rejected_search = read_lines(
        &app,
        &token,
        &format!("{foreign}/search"),
        Some(json!({"search":"synthetic", "limit":1})),
    )
    .await;
    assert_eq!(rejected_search["data"], json!([]));

    let local = format!("/api/v2/billing/settlements/{local_batch}/lines");
    let first = read_lines(&app, &token, &format!("{local}?limit=1"), None).await;
    assert_eq!(first["data"].as_array().expect("first page list").len(), 1);
    assert_eq!(first["data"][0]["id"], json!(newest));
    assert_eq!(first["page"]["has_next"], true);
    let cursor = first["page"]["next_cursor"]
        .as_str()
        .expect("cursor exists");
    let next = read_lines(
        &app,
        &token,
        &format!("{local}?limit=1&cursor={cursor}"),
        None,
    )
    .await;
    assert_eq!(next["data"].as_array().expect("next page list").len(), 1);
    assert_eq!(next["data"][0]["id"], json!(older));
    assert_eq!(next["page"]["has_next"], false);

    let found = read_lines(
        &app,
        &token,
        &format!("{local}/search"),
        Some(json!({"search":"synthetic-older", "limit":1})),
    )
    .await;
    assert_eq!(found["data"][0]["id"], json!(older));
    assert_eq!(found["page"]["has_next"], false);
}
