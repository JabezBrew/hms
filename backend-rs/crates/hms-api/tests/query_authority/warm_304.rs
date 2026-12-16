use crate::support::*;
use axum::extract::ConnectInfo;
use axum::http::{
    header::{ETAG, IF_NONE_MATCH},
    HeaderValue,
};
use hms_observability::RequestMetricsSnapshot;
use std::net::SocketAddr;

#[tokio::test]
async fn published_network_deny_precedes_ward_board_revalidation_on_warm_and_cold_contexts() {
    crate::prepare_test();
    let (config, database) = hospital_app_database();
    let writer = app_with_config(config.clone(), database.clone()).await;
    let reader = app_with_config(config, database).await;
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    grant_test_patient_visibility(&writer, owner_id, PatientDataVisibility::FullClinical).await;
    enroll_owner_test_passkey(&writer).await;
    let owner = Actor::login(&writer, "owner@hms.local").await;

    let board = |peer: SocketAddr, tag: Option<&HeaderValue>| {
        let mut request = Request::get("/api/v2/wards/board?limit=1")
            .header(AUTHORIZATION, owner.bearer())
            .extension(ConnectInfo(peer));
        if let Some(tag) = tag {
            request = request.header(IF_NONE_MATCH, tag);
        }
        reader.clone().oneshot(request.body(Body::empty()).unwrap())
    };
    let offsite = "192.0.2.23:44000".parse().unwrap();
    let first = board(offsite, None).await.unwrap();
    assert_eq!(first.status(), StatusCode::OK);
    let tag = &first.headers()[ETAG];
    let unchanged = board(offsite, Some(tag)).await.unwrap();
    assert_eq!(unchanged.status(), StatusCode::NOT_MODIFIED);

    // A separate app instance can publish a policy without clearing the reader's
    // caches or changing this session, its permissions or the representation.
    let policy = json!({
        "client_request_id": Uuid::new_v4(),
        "expected_version": 1,
        "onsite_cidrs": ["127.0.0.1/32", "::1/128"],
        "offsite_mode": "deny",
        "reason": "Synthetic offsite access change"
    });
    let published = writer
        .oneshot(
            Request::put("/api/v2/admin/network-policy")
                .header(AUTHORIZATION, owner.bearer())
                .header("content-type", "application/json")
                .body(Body::from(policy.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(published.status(), StatusCode::OK);

    // A warm denial uses the combined session and policy check. The cold
    // request checks the session, hydrates the context, then reads policy.
    for (evict, expected_queries) in [(false, 1), (true, 3)] {
        if evict {
            let state = reader.state();
            state.invalidate_auth_cache_for_user(state.facility_id(), owner_id);
        }
        let denied = board(offsite, Some(tag)).await.unwrap();
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);
        assert!(!denied.headers().contains_key(ETAG));
        let metrics = denied.extensions().get::<RequestMetricsSnapshot>().unwrap();
        assert_eq!(metrics.session_probe_count, 1);
        assert_eq!(metrics.db_query_count, expected_queries);
        let body = json_body(denied).await;
        assert!(body["error"]["code"] == "network_access_denied");
        assert!(body.get("data").is_none());
    }
    let onsite = board("127.0.0.1:44000".parse().unwrap(), Some(tag))
        .await
        .unwrap();
    assert_eq!(onsite.status(), StatusCode::NOT_MODIFIED);
}
