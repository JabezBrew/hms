use super::*;

async fn search_catalog(app: &TestApp, actor: &Actor, query: &str) -> axum::response::Response {
    app.clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v2/billing/service-catalog?{query}"))
                .header(AUTHORIZATION, actor.bearer())
                .body(Body::empty())
                .expect("catalog request builds"),
        )
        .await
        .expect("catalog request completes")
}

#[tokio::test]
async fn billing_catalog_search_matches_all_terms_across_local_service_fields() {
    let app = app().await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let limited = Actor::login(&app, "limited@hms.local").await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let other_facility = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO facilities (id, code, name, deployment_profile)
         VALUES ($1, 'BILLING_CATALOG_OTHER', 'Synthetic other facility', 'hospital')",
    )
    .bind(other_facility)
    .execute(&pool)
    .await
    .expect("other facility exists");

    let phrase_match = Uuid::new_v4();
    let separate_match = Uuid::new_v4();
    for (id, owner_facility, code, name, active) in [
        (phrase_match, facility, "BCAT192-A", "Follow Up %_", true),
        (
            separate_match,
            facility,
            "BCAT192-B",
            "Follow Test Up %_",
            true,
        ),
        (Uuid::new_v4(), facility, "BCAT192-C", "Follow Up XY", true),
        (Uuid::new_v4(), facility, "OTHER-CODE", "Follow Up %_", true),
        (
            Uuid::new_v4(),
            facility,
            "BCAT192-INACTIVE",
            "Follow Up %_",
            false,
        ),
        (
            Uuid::new_v4(),
            other_facility,
            "BCAT192-A",
            "Follow Up %_",
            true,
        ),
    ] {
        sqlx::query(
            "INSERT INTO service_catalog (id, facility_id, code, name, service_kind, active, created_at)
             VALUES ($1, $2, $3, $4, 'procedure', $5, '2026-01-01T00:00:00Z')",
        )
        .bind(id)
        .bind(owner_facility)
        .bind(code)
        .bind(name)
        .bind(active)
        .execute(&pool)
        .await
        .expect("synthetic catalog row exists");
    }

    let query = "search=bCaT192%20fOlLoW,uP%20%25_%20pRoCeDuRe&is_active=true&limit=1";
    let mut expected_ids = [phrase_match, separate_match];
    expected_ids.sort_unstable_by(|left, right| right.cmp(left));
    let response = search_catalog(&app, &owner, query).await;
    assert_eq!(response.status(), StatusCode::OK);
    let first = json_body(response).await;
    let first_rows = first["data"].as_array().expect("first page has rows");
    assert_eq!(first_rows.len(), 1);
    assert_eq!(first_rows[0]["id"], expected_ids[0].to_string());
    assert_eq!(first["page"]["has_next"], true);
    let cursor = first["page"]["next_cursor"].as_str().expect("next cursor");

    let response = search_catalog(&app, &owner, &format!("{query}&cursor={cursor}")).await;
    assert_eq!(response.status(), StatusCode::OK);
    let second = json_body(response).await;
    let second_rows = second["data"].as_array().expect("second page has rows");
    assert_eq!(second_rows.len(), 1);
    assert_eq!(second_rows[0]["id"], expected_ids[1].to_string());
    assert_eq!(second["page"]["has_next"], false);

    let quoted_query = "search=BCAT192%20%22Follow%20Up%22%20%25_&is_active=true";
    let response = search_catalog(&app, &owner, quoted_query).await;
    assert_eq!(response.status(), StatusCode::OK);
    let quoted = json_body(response).await;
    let quoted_rows = quoted["data"].as_array().expect("quoted search has rows");
    assert_eq!(quoted_rows.len(), 1);
    assert_eq!(quoted_rows[0]["id"], phrase_match.to_string());

    let response = search_catalog(&app, &limited, query).await;
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
}
