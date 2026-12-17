use crate::support::*;

#[tokio::test]
async fn owner_login_and_confirmation_create_no_factor_grant_or_assurance() {
    let app = app().await;
    for enrolled in [false, true] {
        if enrolled {
            enroll_owner_test_passkey(&app).await;
        }
        let (token, _, _) = login(app.clone(), "owner@hms.local").await;
        let response = fixture_json_post(
            &app,
            Some(&token),
            "/api/v2/auth/reauthenticate",
            json!({"current_password":"incorrect"}),
        )
        .await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        let renewed = step_up_test_session(&app, &token, None).await;
        let claims = access_claims(&renewed);
        let facts = sqlx::query_as::<_, (bool, bool, bool)>(
            "SELECT EXISTS(SELECT 1 FROM refresh_sessions WHERE session_id=$1 AND user_id=$2 AND revoked_at IS NULL AND assurance_version>0),
             EXISTS(SELECT 1 FROM auth_session_assurance WHERE session_id=$1),
             EXISTS(SELECT 1 FROM auth_login_grants WHERE user_id=$2)"
        ).bind(claims.session_id).bind(claims.sub).fetch_one(&app.db_pool().await).await.unwrap();
        assert_eq!(facts, (true, false, false));
    }
}

#[tokio::test]
async fn factor_routes_are_unavailable_even_to_a_signed_in_owner() {
    let app = app().await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    for path in [
        "setup/start",
        "login/passkey/options",
        "login/passkey/verify",
        "login/setup/options",
        "login/setup/verify",
        "login/recovery",
        "assurance/options",
        "assurance/verify",
        "mfa/webauthn/register/options",
        "mfa/webauthn/register/verify",
        "mfa/webauthn/authenticate/options",
        "mfa/webauthn/authenticate/verify",
        "mfa/recovery-codes",
        "mfa/passkeys/00000000-0000-4000-8000-000000000001/disable",
    ] {
        let response = fixture_json_post(
            &app,
            Some(&token),
            &format!("/api/v2/auth/{path}"),
            json!({}),
        )
        .await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
        assert!(!response.headers().contains_key(SET_COOKIE));
    }
    for (method, path) in [
        (Method::GET, "mfa/status"),
        (Method::GET, "mfa/passkeys"),
        (
            Method::PATCH,
            "mfa/passkeys/00000000-0000-4000-8000-000000000001",
        ),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(format!("/api/v2/auth/{path}"))
                    .header(AUTHORIZATION, format!("Bearer {token}"))
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
        assert!(!response.headers().contains_key(SET_COOKIE));
    }
}
