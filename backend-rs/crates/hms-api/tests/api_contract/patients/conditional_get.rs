use super::*;
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, ETAG, IF_NONE_MATCH, VARY};
use axum::response::Response;
use sha2::{Digest, Sha256};

const REGISTRY: &str = "/api/v2/patients?limit=1";

pub(super) async fn revalidate(
    app: &TestApp,
    actor: Option<&Actor>,
    path: &str,
    tag: &str,
) -> Response {
    let mut request = Request::builder()
        .method(Method::GET)
        .uri(path)
        .header(IF_NONE_MATCH, tag)
        .header("x-request-id", "conditional-patient-read");
    if let Some(actor) = actor {
        request = request.header(AUTHORIZATION, actor.bearer());
    }
    app.clone()
        .oneshot(request.body(Body::empty()).expect("GET builds"))
        .await
        .expect("conditional GET completes")
}

fn assert_private_validator(headers: &HeaderMap, tag: &str) {
    assert!(headers[ETAG] == tag);
    assert_eq!(headers[CACHE_CONTROL], "private, no-cache");
    assert_eq!(headers[VARY], "Authorization, Accept-Encoding");
}

pub(super) async fn representation(response: Response) -> (String, Value) {
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[CONTENT_TYPE], "application/json");
    let (parts, body) = response.into_parts();
    let bytes = to_bytes(body, usize::MAX).await.expect("read response");
    let digest = format!("{:x}", Sha256::digest(&bytes));
    let tag = format!("W/\"{}\"", &digest[..16]);
    assert_private_validator(&parts.headers, &tag);
    (tag, serde_json::from_slice(&bytes).expect("valid JSON"))
}

#[tokio::test]
async fn registry_and_chronicle_revalidate_only_for_authorized_current_sessions() {
    let app = app().await;
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
        PatientDataVisibility::ClinicalSummary,
    )
    .await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let limited = Actor::login(&app, "limited@hms.local").await;
    let (registry_tag, list) = representation(api_get(app.clone(), &owner, REGISTRY).await).await;
    let id = list["data"][0]["id"].as_str().expect("seeded patient");
    let chronicle = format!("/api/v2/patients/{id}/chronicle?limit=20");
    let (startup_tag, _) = representation(api_get(app.clone(), &owner, &chronicle).await).await;

    let reads = [
        (REGISTRY, &registry_tag),
        (chronicle.as_str(), &startup_tag),
    ];
    for (path, tag) in reads {
        let unchanged = revalidate(&app, Some(&owner), path, tag).await;
        assert_eq!(unchanged.status(), StatusCode::NOT_MODIFIED);
        assert_private_validator(unchanged.headers(), tag);
        assert_eq!(
            unchanged.headers()["x-request-id"],
            "conditional-patient-read"
        );
        let body = to_bytes(unchanged.into_body(), 0).await.expect("empty 304");
        assert!(body.is_empty());

        for (actor, expected) in [
            (None, StatusCode::UNAUTHORIZED),
            (Some(&limited), StatusCode::FORBIDDEN),
        ] {
            let denied = revalidate(&app, actor, path, tag).await;
            assert_eq!(denied.status(), expected);
            assert!(!denied.headers().contains_key(ETAG));
        }
    }

    let logout = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/auth/logout")
                .header(COOKIE, owner.cookie_header())
                .header("x-hms-csrf", owner.csrf_token())
                .body(Body::empty())
                .expect("logout builds"),
        )
        .await
        .expect("logout completes");
    assert_eq!(logout.status(), StatusCode::OK);
    for (path, tag) in reads {
        let revoked = revalidate(&app, Some(&owner), path, tag).await;
        assert_eq!(revoked.status(), StatusCode::UNAUTHORIZED);
        assert!(!revoked.headers().contains_key(ETAG));
    }
}

#[tokio::test]
async fn patient_writes_replace_validators_and_revoked_access_precedes_comparison() {
    let app = app().await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    // A new registry entry has no care relationship. Only the temporary grant
    // below can permit this actor to view its Chronicle.
    let created = api_post_json(
        app.clone(),
        &owner,
        "/api/v2/patients",
        json!({
            "first_name": "Synthetic", "last_name": "Fixture",
            "date_of_birth": "1999-01-01", "sex": "female"
        }),
    )
    .await;
    assert_eq!(created.status(), StatusCode::OK);
    let patient = json_body(created).await;
    let id = patient["data"]["id"].as_str().expect("new patient");
    let path = format!("/api/v2/patients/{id}");
    let chronicle = format!("{path}/chronicle");
    let grant = api_post_json(
        app.clone(),
        &owner,
        format!("{path}/break-glass"),
        json!({ "category": "urgent_clinical_continuity" }),
    )
    .await;
    assert_eq!(grant.status(), StatusCode::OK);
    let (list_tag, list) = representation(api_get(app.clone(), &owner, REGISTRY).await).await;
    assert!(list["data"][0]["id"] == id);
    let (startup_tag, startup) =
        representation(api_get(app.clone(), &owner, &chronicle).await).await;
    assert!(startup["data"]["access_source"] == "break_glass");

    let updated = api_patch_json(
        app.clone(),
        &owner,
        &path,
        json!({ "first_name": "Revised" }),
    )
    .await;
    assert_eq!(updated.status(), StatusCode::OK);
    let updated = json_body(updated).await;
    let display = &updated["data"]["display_name"];
    assert!(display.is_string() && display != &list["data"][0]["display_name"]);

    let (new_list_tag, list) =
        representation(revalidate(&app, Some(&owner), REGISTRY, &list_tag).await).await;
    assert!(new_list_tag != list_tag);
    assert!(&list["data"][0]["display_name"] == display);
    let (new_startup_tag, startup) =
        representation(revalidate(&app, Some(&owner), &chronicle, &startup_tag).await).await;
    assert!(new_startup_tag != startup_tag);
    assert!(&startup["data"]["patient"]["display_name"] == display);

    let ended = api_post_json(
        app.clone(),
        &owner,
        format!("{path}/break-glass/end"),
        json!({}),
    )
    .await;
    assert_eq!(ended.status(), StatusCode::OK);
    let denied = revalidate(&app, Some(&owner), &chronicle, &new_startup_tag).await;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    assert!(!denied.headers().contains_key(ETAG));

    // The same session still has a token, but its permission version is stale.
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
        PatientDataVisibility::ClinicalSummary,
    )
    .await;
    let stale = revalidate(&app, Some(&owner), REGISTRY, &new_list_tag).await;
    assert_eq!(stale.status(), StatusCode::UNAUTHORIZED);
    assert!(!stale.headers().contains_key(ETAG));
}
