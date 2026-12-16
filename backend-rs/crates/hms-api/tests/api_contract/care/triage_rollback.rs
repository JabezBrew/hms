use super::triage_handoff::Handoff;
use super::*;
use std::time::Duration as Wait;

#[tokio::test]
async fn losing_the_handoff_database_session_before_commit_leaves_no_partial_booking() {
    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "connection loss requires an isolated test database"
    );
    let app = app().await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let handoff = Handoff::prepare(&app, &owner).await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();

    // The audit follows both the appointment and receipt inserts in this
    // transaction. Stop only this fixture's writer at that exact statement.
    let mut gate = pool.begin().await.expect("audit gate opens");
    sqlx::query("LOCK TABLE audit_events IN SHARE MODE")
        .execute(&mut *gate)
        .await
        .expect("audit gate closes");
    let blocker: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut *gate)
        .await
        .expect("gate session is known");
    let disconnect = async {
        loop {
            let interrupted: Option<bool> = sqlx::query_scalar(
                "SELECT pg_terminate_backend(pid, 1000) FROM pg_stat_activity
                 WHERE current_database() ~ '^hms_v2_test_[0-9a-f]{32}(_[0-9a-f]{16})?$'
                   AND datname = current_database() AND usename = current_user
                   AND wait_event_type = 'Lock' AND $1 = ANY(pg_blocking_pids(pid))
                   AND strpos(query, 'INSERT INTO audit_events') > 0
                   AND strpos(query, 'triage.clinic_handoff_booked') > 0",
            )
            .bind(blocker)
            .fetch_optional(&pool)
            .await
            .expect("fixture writer can be inspected");
            if let Some(terminated) = interrupted {
                assert!(terminated, "fixture writer disconnected");
                break;
            }
            tokio::time::sleep(Wait::from_millis(10)).await;
        }
    };
    let submit = api_post_json(app.clone(), &owner, &handoff.path, handoff.booking.clone());
    let (response, ()) = tokio::time::timeout(Wait::from_secs(5), async {
        tokio::join!(submit, disconnect)
    })
    .await
    .expect("handoff reached the final audit and lost its database connection");
    gate.rollback().await.expect("audit gate opens again");

    // The caller cannot infer rollback from a disconnected database. Only
    // the isolated test can verify it before making a deliberate new attempt.
    assert_eq!(response.status(), StatusCode::CONFLICT);
    let result = json_body(response).await;
    assert_eq!(result["error"]["code"], "triage_handoff_write_unconfirmed");
    assert!(result.get("data").is_none());
    handoff.assert_counts(&pool, facility, 0).await;
    assert_eq!(
        api_get(app.clone(), &owner, &handoff.receipt_path)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    let saved = api_post_json(app.clone(), &owner, &handoff.path, handoff.booking.clone()).await;
    assert_eq!(saved.status(), StatusCode::OK);
    handoff.assert_counts(&pool, facility, 1).await;
}
