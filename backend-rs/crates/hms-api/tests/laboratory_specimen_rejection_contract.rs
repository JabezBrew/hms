//! Public specimen receipt and rejection, exact replay and result-entry fencing.
mod support;
use support::*;

async fn accepted(response: axum::response::Response) -> Value {
    let status = response.status();
    let body = json_body(response).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "error code: {}",
        body["error"]["code"].as_str().unwrap_or("none")
    );
    body["data"].clone()
}

fn id(value: &Value) -> Uuid {
    Uuid::parse_str(value.as_str().unwrap()).unwrap()
}

#[tokio::test]
async fn rejected_specimen_keeps_existing_results_and_refuses_new_single_and_bulk_results() {
    let app = app().await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let owner = Actor::login(&app, "owner@hms.local").await;
    let patient = id(
        &accepted(api_get(app.clone(), &owner, "/api/v2/patients?limit=1").await).await[0]["id"],
    );
    let tests = [Uuid::new_v4(), Uuid::new_v4()];
    for test in tests {
        sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type) VALUES($1,$2,$3,'Synthetic specimen test','blood')")
            .bind(test).bind(facility).bind(test.simple().to_string()).execute(&pool).await.unwrap();
    }
    let order = id(&accepted(
        api_post_json(
            app.clone(),
            &owner,
            "/api/v2/laboratory/orders",
            json!({"patient_id":patient,"test_ids":tests,"priority":"routine"}),
        )
        .await,
    )
    .await["id"]);
    let specimen = id(&accepted(
        api_post_json(
            app.clone(),
            &owner,
            "/api/v2/laboratory/specimens",
            json!({"order_id":order,"specimen_type":"blood"}),
        )
        .await,
    )
    .await["id"]);
    let original = accepted(
        api_post_json(
            app.clone(),
            &owner,
            "/api/v2/laboratory/results",
            json!({"specimen_id":specimen,"test_id":tests[0],"value":"Synthetic result"}),
        )
        .await,
    )
    .await;
    let path = format!("/api/v2/laboratory/specimens/{specimen}/reject");
    for invalid in [
        json!({"reason":"   "}),
        json!({"reason":"X".repeat(1001)}),
        json!({"reason":"Contains\ncontrol"}),
    ] {
        let response = api_post_json(app.clone(), &owner, &path, invalid).await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }
    let rejected = accepted(
        api_post_json(
            app.clone(),
            &owner,
            &path,
            json!({"reason":"  Synthetic specimen issue  "}),
        )
        .await,
    )
    .await;
    assert_eq!(rejected["status"], "rejected");
    assert_eq!(rejected["id"], specimen.to_string());
    assert!(rejected.get("rejection_reason").is_none());

    let replay = accepted(
        api_post_json(
            app.clone(),
            &owner,
            &path,
            json!({"reason":"Synthetic specimen issue"}),
        )
        .await,
    )
    .await;
    assert_eq!(replay, rejected);
    let changed = api_post_json(
        app.clone(),
        &owner,
        &path,
        json!({"reason":"Different reason"}),
    )
    .await;
    assert_eq!(changed.status(), StatusCode::CONFLICT);
    let counts: (i64, i64, bool) = sqlx::query_as(r#"
        SELECT (SELECT count(*) FROM laboratory_specimen_rejections WHERE specimen_id=$1 AND reason='Synthetic specimen issue'),
               (SELECT count(*) FROM audit_events WHERE resource_id=$1 AND event_type='laboratory.specimen.rejected' AND metadata='{}'::jsonb),
               (SELECT status='result_entered' FROM lab_orders WHERE id=$2)
    "#).bind(specimen).bind(order).fetch_one(&pool).await.unwrap();
    assert_eq!(counts, (1, 1, true));

    let received = api_post_json(
        app.clone(),
        &owner,
        format!("/api/v2/laboratory/specimens/{specimen}/receive"),
        json!({}),
    )
    .await;
    assert_eq!(received.status(), StatusCode::CONFLICT);
    for (path, input) in [
        (
            "/api/v2/laboratory/results",
            json!({"specimen_id":specimen,"test_id":tests[1],"value":"Late synthetic result"}),
        ),
        (
            "/api/v2/laboratory/results/bulk",
            json!({"order_id":order,"specimen_id":specimen,"results":[{"test_id":tests[1],"value":"Late synthetic result"}]}),
        ),
    ] {
        assert_eq!(
            api_post_json(app.clone(), &owner, path, input)
                .await
                .status(),
            StatusCode::CONFLICT
        );
    }
    let native = sqlx::query(r#"INSERT INTO lab_results(id,facility_id,order_id,specimen_id,patient_id,test_id,value,status)
        VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,'Synthetic native result','entered')"#)
        .bind(facility).bind(order).bind(specimen).bind(patient).bind(tests[1]).execute(&pool).await;
    assert!(native
        .err()
        .and_then(|error| error.as_database_error().map(|db| db.message().to_owned()))
        .is_some_and(|message| message == "laboratory_result_specimen_rejected"));
    let stored = accepted(
        api_get(
            app.clone(),
            &owner,
            format!("/api/v2/laboratory/results/{}", id(&original["id"])),
        )
        .await,
    )
    .await;
    assert_eq!(stored, original);
    let listed =
        accepted(api_get(app, &owner, "/api/v2/laboratory/specimens?limit=100").await).await;
    assert!(!listed.to_string().contains("Synthetic specimen issue"));
}

#[tokio::test]
async fn specimen_receive_retains_exact_active_order_and_replays_closed_receipt_without_mutation() {
    let app = app().await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let owner = Actor::login(&app, "owner@hms.local").await;
    let patient = id(
        &accepted(api_get(app.clone(), &owner, "/api/v2/patients?limit=1").await).await[0]["id"],
    );
    let test = Uuid::new_v4();
    sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type) VALUES($1,$2,$3,'Synthetic receipt test','blood')")
        .bind(test).bind(facility).bind(test.simple().to_string()).execute(&pool).await.unwrap();

    let mut orders = Vec::new();
    let mut specimens = Vec::new();
    for count in [2, 1] {
        let order = accepted(
            api_post_json(
                app.clone(),
                &owner,
                "/api/v2/laboratory/orders",
                json!({"patient_id":patient,"test_ids":[test],"priority":"routine"}),
            )
            .await,
        )
        .await;
        let order = id(&order["id"]);
        orders.push(order);
        for _ in 0..count {
            let specimen = accepted(
                api_post_json(
                    app.clone(),
                    &owner,
                    "/api/v2/laboratory/specimens",
                    json!({"order_id":order,"specimen_type":"blood"}),
                )
                .await,
            )
            .await;
            specimens.push(id(&specimen["id"]));
        }
    }
    let [open, to_verify] = orders.try_into().unwrap();
    let [selected, sibling, verified_specimen] = specimens.try_into().unwrap();
    let path = |specimen: Uuid| format!("/api/v2/laboratory/specimens/{specimen}/receive");
    let limited = Actor::login(&app, "limited@hms.local").await;
    let denied = api_post_json(app.clone(), &limited, path(selected), json!({})).await;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);

    let mut close = pool.begin().await.unwrap();
    sqlx::query("UPDATE lab_orders SET status='cancelled' WHERE facility_id=$1 AND id=$2")
        .bind(facility)
        .bind(open)
        .execute(&mut *close)
        .await
        .unwrap();
    let busy = api_post_json(app.clone(), &owner, path(selected), json!({})).await;
    assert_eq!(busy.status(), StatusCode::CONFLICT);
    close.rollback().await.unwrap();

    let received =
        accepted(api_post_json(app.clone(), &owner, path(selected), json!({})).await).await;
    assert_eq!(received["id"], json!(selected));
    assert_eq!(received["order_id"], json!(open));
    assert_eq!(received["patient_id"], json!(patient));
    assert_eq!(received["status"], "received");
    let parent_status: String = sqlx::query_scalar("SELECT status FROM lab_orders WHERE id=$1")
        .bind(open)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(parent_status, "specimen_collected");
    let received_at: chrono::DateTime<chrono::Utc> =
        sqlx::query_scalar("SELECT updated_at FROM lab_specimens WHERE id=$1")
            .bind(selected)
            .fetch_one(&pool)
            .await
            .unwrap();

    let closed = api_post_json(
        app.clone(),
        &owner,
        format!("/api/v2/laboratory/orders/{open}/cancel"),
        json!({"cancellation_reason":"Synthetic receipt lifecycle case"}),
    )
    .await;
    assert_eq!(closed.status(), StatusCode::OK);
    let replay =
        accepted(api_post_json(app.clone(), &owner, path(selected), json!({})).await).await;
    assert_eq!(replay, received);
    let replay_time: chrono::DateTime<chrono::Utc> =
        sqlx::query_scalar("SELECT updated_at FROM lab_specimens WHERE id=$1")
            .bind(selected)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(replay_time, received_at);

    sqlx::query("UPDATE lab_orders SET status='verified' WHERE facility_id=$1 AND id=$2")
        .bind(facility)
        .bind(to_verify)
        .execute(&pool)
        .await
        .unwrap();
    for unavailable in [sibling, verified_specimen] {
        let closed_receipt = api_post_json(app.clone(), &owner, path(unavailable), json!({})).await;
        assert_eq!(closed_receipt.status(), StatusCode::CONFLICT);
        let state: String = sqlx::query_scalar("SELECT status FROM lab_specimens WHERE id=$1")
            .bind(unavailable)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(state, "collected");
    }
}
