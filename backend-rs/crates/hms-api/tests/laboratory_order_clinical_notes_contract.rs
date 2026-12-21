mod support;
use support::*;

const ORDERS: &str = "/api/v2/laboratory/orders";
const SENTINEL: &str = "synthorderindication7x9q";

#[tokio::test]
async fn order_notes_are_saved_but_exposed_only_by_authorized_exact_detail() {
    let app = app().await;
    let operator = Actor::login(&app, "owner@hms.local").await;
    let reviewer_id = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    for permission in [
        PermissionCode::PatientDemographicsView,
        PermissionCode::LaboratoryResultVerify,
    ] {
        grant_test_permission(&app, reviewer_id, permission).await;
    }
    grant_test_feature(&app, reviewer_id, FeatureKey::Laboratory).await;
    for visibility in [
        PatientDataVisibility::Demographics,
        PatientDataVisibility::Laboratory,
    ] {
        grant_test_patient_visibility(&app, reviewer_id, visibility).await;
    }
    let reviewer = Actor::login(&app, "limited@hms.local").await;
    let patient = json_body(api_get(app.clone(), &operator, "/api/v2/patients?limit=1").await)
        .await["data"][0]["id"]
        .clone();
    let test = json_body(
        api_get(
            app.clone(),
            &operator,
            "/api/v2/laboratory/test-catalog?limit=1",
        )
        .await,
    )
    .await["data"][0]["id"]
        .clone();
    let notes = format!("{SENTINEL}\n\nSynthetic multiline order context.\tSecond observation.");
    let create_order = |clinical_notes: Option<&str>| {
        let mut body = json!({"patient_id":patient, "test_ids":[test], "priority":"routine"});
        if let Some(value) = clinical_notes {
            body["clinical_notes"] = json!(value);
        }
        body
    };
    let response = api_post_json(app.clone(), &operator, ORDERS, create_order(Some(&notes))).await;
    assert_eq!(response.status(), StatusCode::OK);
    let created = json_body(response).await;
    assert!(created["data"].get("clinical_notes").is_none());
    assert!(created["data"].get("patient_context").is_none());
    let id = Uuid::parse_str(created["data"]["id"].as_str().unwrap()).unwrap();
    let detail = format!("{ORDERS}/{id}");

    let summary = api_get(app.clone(), &operator, &detail).await;
    assert_eq!(summary.status(), StatusCode::OK);
    let summary = json_body(summary).await;
    assert!(summary["data"].get("clinical_notes").is_none());
    assert!(summary["data"].get("patient_context").is_none());
    let authorized_detail = api_get(app.clone(), &reviewer, &detail).await;
    assert_eq!(authorized_detail.status(), StatusCode::OK);
    let value = json_body(authorized_detail).await;
    assert!(value["data"]["clinical_notes"].as_str() == Some(notes.as_str()));
    assert_eq!(value["data"]["id"], created["data"]["id"]);
    let context = &value["data"]["patient_context"];
    assert_eq!(context.as_object().unwrap().len(), 8);
    for key in ["patient_name", "date_of_birth", "sex", "ordering_clinician"] {
        assert!(context[key].as_str().is_some_and(|s| !s.is_empty()));
    }
    for key in ["ward_name", "bed_number", "clinic_name", "prior_results"] {
        assert!(context.get(key).is_some());
    }

    let list = api_get(app.clone(), &reviewer, format!("{ORDERS}?limit=25")).await;
    assert_eq!(list.status(), StatusCode::OK);
    let list = json_body(list).await;
    assert!(list["data"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["id"] == created["data"]["id"]));
    assert!(!list.to_string().contains(SENTINEL));
    assert!(list["data"]
        .as_array()
        .unwrap()
        .iter()
        .all(|row| row.get("clinical_notes").is_none() && row.get("patient_context").is_none()));
    let search = api_post_json(
        app.clone(),
        &reviewer,
        format!("{ORDERS}/search"),
        json!({"search":SENTINEL}),
    )
    .await;
    assert_eq!(search.status(), StatusCode::OK);
    assert!(json_body(search).await["data"]
        .as_array()
        .unwrap()
        .is_empty());

    let pool = app.db_pool().await;
    let stored: Option<String> =
        sqlx::query_scalar("SELECT clinical_notes FROM lab_orders WHERE id=$1")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(stored.as_deref() == Some(notes.as_str()));
    let indexed_or_audited: bool = sqlx::query_scalar(
        r#"SELECT EXISTS(SELECT 1 FROM search_documents d WHERE to_jsonb(d)::text LIKE '%' || $1 || '%')
            OR EXISTS(SELECT 1 FROM audit_events a WHERE a.metadata::text LIKE '%' || $1 || '%')"#,
    )
    .bind(SENTINEL)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(!indexed_or_audited);

    sqlx::query("DELETE FROM user_patient_visibility WHERE user_id=$1 AND visibility='laboratory'")
        .bind(reviewer_id)
        .execute(&pool)
        .await
        .unwrap();
    let revoked = api_get(app.clone(), &reviewer, &detail).await;
    assert!(matches!(
        revoked.status(),
        StatusCode::OK | StatusCode::FORBIDDEN
    ));
    let revoked = json_body(revoked).await;
    assert!(!revoked.to_string().contains(SENTINEL));
    assert!(revoked["data"].get("patient_context").is_none());

    let without_notes = api_post_json(app.clone(), &operator, ORDERS, create_order(None)).await;
    assert_eq!(without_notes.status(), StatusCode::OK);
    let without_notes = json_body(without_notes).await;
    let without_id = Uuid::parse_str(without_notes["data"]["id"].as_str().unwrap()).unwrap();
    let stored: Option<String> =
        sqlx::query_scalar("SELECT clinical_notes FROM lab_orders WHERE id=$1")
            .bind(without_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(stored.is_none());

    let count_before: i64 = sqlx::query_scalar("SELECT count(*) FROM lab_orders")
        .fetch_one(&pool)
        .await
        .unwrap();
    for invalid in ["😀".repeat(1001), format!("{SENTINEL}\u{0000}")] {
        let refusal =
            api_post_json(app.clone(), &operator, ORDERS, create_order(Some(&invalid))).await;
        assert_eq!(refusal.status(), StatusCode::BAD_REQUEST);
        let refusal = json_body(refusal).await;
        assert!(!refusal.to_string().contains(SENTINEL));
    }
    let count_after: i64 = sqlx::query_scalar("SELECT count(*) FROM lab_orders")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count_before, count_after);
}
