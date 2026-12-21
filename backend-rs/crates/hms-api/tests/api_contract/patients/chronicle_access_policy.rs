use super::conditional_get::{representation, revalidate};
use super::*;
use axum::extract::ConnectInfo;
use axum::http::header::{CACHE_CONTROL, ETAG};
use axum::response::Response;
use hms_db::provision::{LIMITED_USER_ID, OWNER_USER_ID};
use std::net::SocketAddr;

const POLICY: &str = "/api/v2/admin/chronicle-access";

fn update_request(authorization: Option<String>, payload: Value) -> Request<Body> {
    let mut request = Request::put(POLICY).header("content-type", "application/json");
    if let Some(header) = authorization {
        request = request.header(AUTHORIZATION, header);
    }
    request.body(Body::from(payload.to_string())).unwrap()
}

async fn put(app: &TestApp, actor: &Actor, require: bool, version: i64) -> Response {
    let payload = json!({"require_care_team":require,"expected_version":version});
    app.clone()
        .oneshot(update_request(Some(actor.bearer()), payload))
        .await
        .unwrap()
}

async fn assert_policy(response: Response, require: bool, version: i64) {
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[CACHE_CONTROL], "private, no-store");
    assert_eq!(
        json_body(response).await["data"],
        json!({"require_care_team": require, "version": version})
    );
}

async fn unassigned_chart(app: &TestApp, owner: &Actor) -> String {
    let created = api_post_json(
        app.clone(),
        owner,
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
    format!("/api/v2/patients/{id}/chronicle")
}

#[tokio::test]
async fn changes_require_current_onsite_authority_and_strict_input() {
    let app = app().await;
    enroll_owner_test_passkey(&app).await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let limited = Actor::login(&app, "limited@hms.local").await;
    let proposed = json!({"require_care_team":true,"expected_version":0});
    for request in [
        Request::get(POLICY).body(Body::empty()).unwrap(),
        update_request(None, proposed.clone()),
    ] {
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }
    assert_forbidden(api_get(app.clone(), &limited, POLICY).await).await;
    assert_forbidden(put(&app, &limited, true, 0).await).await;

    let bearer = format!("Bearer {token}");
    let mut offsite = update_request(Some(bearer.clone()), proposed.clone());
    offsite.extensions_mut().insert(ConnectInfo(
        "192.0.2.23:44000".parse::<SocketAddr>().unwrap(),
    ));
    assert_forbidden(app.clone().oneshot(offsite).await.unwrap()).await;

    for payload in [
        json!([false, 0]),
        json!({"require_care_team":false}),
        json!({"require_care_team":false,"expected_version":-1}),
        json!({"require_care_team":false,"expected_version":0,"facility_id":Uuid::new_v4()}),
    ] {
        let request = update_request(Some(bearer.clone()), payload);
        let body = assert_bad_request(app.clone().oneshot(request).await.unwrap()).await;
        assert_eq!(body["error"]["code"], "invalid_chronicle_access_request");
    }
    // Remove only the server-side freshness proof. The bearer still names a
    // valid administrator and must not be enough to change facility access.
    let claims = access_claims(&token);
    let expired = sqlx::query(if hms_domain::auth::MFA_ENABLED {
        "DELETE FROM auth_session_assurance WHERE session_id=$1"
    } else {
        "UPDATE refresh_sessions SET password_verified_at=clock_timestamp()-interval '16 minutes'
         WHERE session_id=$1"
    })
    .bind(claims.session_id)
    .execute(&app.db_pool().await)
    .await
    .unwrap();
    assert_eq!(expired.rows_affected(), 1);
    app.state().invalidate_auth_cache_for_session(
        claims.facility_id,
        claims.sub,
        claims.session_id,
    );
    let request = update_request(Some(bearer), proposed);
    let denied = assert_forbidden(app.clone().oneshot(request).await.unwrap()).await;
    assert_eq!(
        denied["error"]["code"],
        if hms_domain::auth::MFA_ENABLED {
            "passkey_verification_required"
        } else {
            "reauth_required"
        }
    );
    let owner = Actor::login(&app, "owner@hms.local").await;
    assert_policy(api_get(app.clone(), &owner, POLICY).await, false, 0).await;
}

#[tokio::test]
async fn restoring_team_checks_revokes_warm_reads_even_on_another_server() {
    let (config, database) = hospital_app_database();
    let admin = app_with_config(config.clone(), Arc::clone(&database)).await;
    let reader = app_with_config(config, database).await;
    enroll_owner_test_passkey(&admin).await;
    let owner = Actor::login(&admin, "owner@hms.local").await;
    let path = unassigned_chart(&admin, &owner).await;
    let id = Uuid::from_u128(LIMITED_USER_ID);
    grant_test_feature(&reader, id, FeatureKey::Encounters).await;
    grant_test_permission(&reader, id, PermissionCode::PatientDemographicsView).await;
    grant_test_permission(&reader, id, PermissionCode::ClinicalDocumentationView).await;
    grant_test_patient_visibility(&reader, id, PatientDataVisibility::Demographics).await;
    grant_test_patient_visibility(&reader, id, PatientDataVisibility::FullClinical).await;
    let clinician = Actor::login(&reader, "limited@hms.local").await;

    assert_policy(api_get(admin.clone(), &owner, POLICY).await, false, 0).await;
    assert_policy(put(&admin, &owner, true, 0).await, true, 1).await;
    let stale = put(&admin, &owner, false, 0).await;
    let body = assert_json_status(stale, StatusCode::CONFLICT).await;
    assert_eq!(body["error"]["code"], "chronicle_access_version_conflict");
    assert_policy(api_get(admin.clone(), &owner, POLICY).await, true, 1).await;
    assert_forbidden(api_get(reader.clone(), &clinician, &path).await).await;
    assert_policy(put(&admin, &owner, false, 1).await, false, 2).await;

    // Administrative authority does not grant clinical visibility. A clinician
    // without write permission receives the same read projection as before.
    assert_forbidden(api_get(reader.clone(), &owner, &path).await).await;
    let (tag, chart) = representation(api_get(reader.clone(), &clinician, &path).await).await;
    assert_eq!(chart["data"]["access_source"], "workflow");
    let permissions = &chart["data"]["permissions"];
    assert_eq!(permissions["can_view_full_clinical"], true);
    assert_eq!(permissions["can_add_note"], false);
    let unchanged = revalidate(&reader, Some(&clinician), &path, &tag).await;
    assert_eq!(unchanged.status(), StatusCode::NOT_MODIFIED);
    let supplemental = [format!("{path}/timeline"), format!("{path}/print")];
    for target in &supplemental {
        assert_eq!(
            api_get(reader.clone(), &clinician, target).await.status(),
            StatusCode::OK
        );
    }

    assert_policy(put(&admin, &owner, true, 2).await, true, 3).await;
    let denied = revalidate(&reader, Some(&clinician), &path, &tag).await;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    assert!(!denied.headers().contains_key(ETAG));
    for target in &supplemental {
        assert_forbidden(api_get(reader.clone(), &clinician, target).await).await;
    }
    let events: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_events WHERE facility_id=$1 AND resource_id=$1
         AND actor_user_id=$2 AND resource_type='chronicle_access_policy'
         AND event_type='admin.chronicle_access_policy.updated'",
    )
    .bind(admin.state().facility_id())
    .bind(Uuid::from_u128(OWNER_USER_ID))
    .fetch_one(&admin.db_pool().await)
    .await
    .unwrap();
    assert_eq!(events, 3, "only committed changes should be audited");
}

#[tokio::test]
async fn default_access_preserves_summary_and_documentation_limits() {
    let app = app().await;
    enroll_owner_test_passkey(&app).await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let path = unassigned_chart(&app, &owner).await;
    assert_policy(api_get(app.clone(), &owner, POLICY).await, false, 0).await;
    assert_forbidden(api_get(app.clone(), &owner, &path).await).await;

    let id = Uuid::from_u128(LIMITED_USER_ID);
    grant_test_feature(&app, id, FeatureKey::Encounters).await;
    grant_test_permission(&app, id, PermissionCode::PatientDemographicsView).await;
    grant_test_patient_visibility(&app, id, PatientDataVisibility::Demographics).await;
    grant_test_patient_visibility(&app, id, PatientDataVisibility::ClinicalSummary).await;
    let limited = Actor::login(&app, "limited@hms.local").await;
    assert_forbidden(api_get(app.clone(), &limited, &path).await).await;

    grant_test_permission(&app, id, PermissionCode::ClinicalDocumentationView).await;
    let summary = Actor::login(&app, "limited@hms.local").await;
    let (_, chart) = representation(api_get(app.clone(), &summary, &path).await).await;
    let permissions = &chart["data"]["permissions"];
    assert_eq!(permissions["can_view_chronicle"], true);
    assert_eq!(permissions["can_view_full_clinical"], false);
    assert_eq!(permissions["can_add_note"], false);
    assert_eq!(permissions["can_record_vitals"], false);
}
