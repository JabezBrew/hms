use crate::support::*;
use hms_db::provision::{LIMITED_USER_ID, OWNER_USER_ID};

#[tokio::test]
async fn warm_requests_isolate_users_and_recheck_the_live_facility_profile() {
    const CAPABILITIES: &str = "/api/v2/system/deployment-capabilities";
    const ME: &str = "/api/v2/auth/me";
    crate::prepare_test();
    let app = app().await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let limited = Actor::login(&app, "limited@hms.local").await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();

    for (actor, user) in [(&owner, OWNER_USER_ID), (&limited, LIMITED_USER_ID)] {
        let response = api_get(app.clone(), actor, ME).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert!(json_body(response).await["data"]["id"] == json!(Uuid::from_u128(user)));
    }
    assert_eq!(
        api_get(app.clone(), &owner, CAPABILITIES).await.status(),
        StatusCode::OK
    );
    let denied = api_get(app.clone(), &limited, CAPABILITIES).await;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    assert!(json_body(denied).await["error"]["code"] == "permission_denied");

    // Keep the account and token versions equal. Only the session's issue
    // version disagrees, so checking the account alone would admit this token.
    let changed = sqlx::query(
        "UPDATE refresh_sessions SET permission_version_at_issue = permission_version_at_issue + 1
         WHERE facility_id = $1 AND user_id = $2 AND revoked_at IS NULL",
    )
    .bind(facility)
    .bind(Uuid::from_u128(LIMITED_USER_ID))
    .execute(&pool)
    .await
    .unwrap();
    assert!(changed.rows_affected() > 0);
    for path in [CAPABILITIES, ME] {
        assert_eq!(
            api_get(app.clone(), &limited, path).await.status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            api_get(app.clone(), &owner, path).await.status(),
            StatusCode::OK
        );
    }

    // The owner's session and permission versions still match.
    sqlx::query("UPDATE facilities SET deployment_profile = 'clinic' WHERE id = $1")
        .bind(facility)
        .execute(&pool)
        .await
        .unwrap();
    for path in [CAPABILITIES, ME] {
        assert_eq!(
            api_get(app.clone(), &owner, path).await.status(),
            StatusCode::UNAUTHORIZED
        );
    }
}
