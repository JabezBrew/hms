use super::pool_bulkhead_contract::wait_for_reader;
use crate::support::*;
use std::time::Duration as StdDuration;

#[tokio::test]
async fn dashboard_and_analytics_reads_do_not_borrow_the_clinical_connection() {
    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "table locks require an isolated fixture",
    );
    let (mut config, database) = hospital_app_database();
    config.database_max_connections = 1;
    config.background_database_max_connections = 1;
    // Allow the blocked triage request to outlive the whole group of reads.
    config.database_statement_timeout_ms = 15_000;
    let app = app_with_config(config, database).await;
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    grant_test_permission(&app, owner_id, PermissionCode::SystemOpsView).await;
    grant_test_patient_visibility(&app, owner_id, PatientDataVisibility::FullClinical).await;
    let owner = Actor::login(&app, "owner@hms.local").await;

    let fixture = app.db_pool().await;
    let mut blocker = fixture.begin().await.unwrap();
    sqlx::query("LOCK TABLE triage_queue IN ACCESS EXCLUSIVE MODE")
        .execute(&mut *blocker)
        .await
        .unwrap();
    let dashboards = async {
        wait_for_reader(&mut blocker, "triage_queue").await;
        assert_eq!(app.state().postgres_pool_size(), 1);
        assert_eq!(app.state().postgres_pool_idle(), 0);

        let ward = Uuid::from_u128(hms_db::provision::DEFAULT_WARD_ID);
        let scoped_analytics = format!("/api/v2/wards/analytics?ward_id={ward}");
        for (name, path) in [
            ("snapshot", "/api/v2/dashboards/snapshot"),
            ("capacity", "/api/v2/dashboards/admin-v2/capacity"),
            ("ward analytics", scoped_analytics.as_str()),
            ("referral SLA", "/api/v2/referrals/sla-dashboard"),
            ("billing", "/api/v2/billing/dashboard-summary"),
            ("inventory", "/api/v2/inventory/dashboard-summary"),
            (
                "posted dispensing",
                "/api/v2/inventory/analytics/consumption?start_at=2026-01-01T00:00:00Z&end_at=2026-01-02T00:00:00Z",
            ),
            ("operations database", "/api/v2/ops/database"),
        ] {
            let response = api_get(app.clone(), &owner, path).await;
            assert_eq!(response.status(), StatusCode::OK, "{name}");
        }
        // Reports remain available. Their API status must still reflect the
        // blocked clinical connection, even with an idle background pool.
        let (overview, health) = tokio::time::timeout(StdDuration::from_secs(2), async {
            tokio::join!(
                api_get(app.clone(), &owner, "/api/v2/ops/overview"),
                app.clone().oneshot(
                    Request::get("/api/v2/health/ready")
                        .body(Body::empty())
                        .unwrap()
                )
            )
        })
        .await
        .expect("diagnostics finish before the clinical slot is released");
        assert_eq!(overview.status(), StatusCode::OK);
        let body = json_body(overview).await;
        let health = health.unwrap();
        assert_eq!(health.status(), StatusCode::SERVICE_UNAVAILABLE);
        let readiness = json_body(health).await;
        let api = &body["data"]["api"];
        assert_eq!(api["ready"], false);
        assert_eq!(api["status"], "not_ready");
        assert_eq!(api["status"], readiness["data"]["status"]);
        assert_eq!(api["dependencies"], readiness["data"]["dependencies"]);
        assert_eq!(
            api["dependencies"],
            json!([{"name": "postgres", "ready": false}])
        );
        let pools = body["data"]["db_pool"]["pools"].as_array().unwrap();
        let primary = pools.iter().find(|pool| pool["name"] == "primary").unwrap();
        assert_eq!(primary["pressure_state"], "saturated");
        let background = pools
            .iter()
            .find(|pool| pool["name"] == "background")
            .unwrap();
        assert_eq!(background["max_connections"], 1);
        assert_eq!(background["size"], 1);
        assert!(pools.iter().any(|pool| pool["name"] == "auth"));

        // The stale snapshot queues refresh asynchronously. Check for the
        // committed job before releasing the only clinical connection.
        tokio::time::timeout(StdDuration::from_secs(2), async {
            while !sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM jobs WHERE kind = $1 AND status = 'queued')",
            )
            .bind(hms_db::dashboard::DASHBOARD_REFRESH_JOB_KIND)
            .fetch_one(&mut *blocker)
            .await
            .unwrap()
            {
                tokio::time::sleep(StdDuration::from_millis(10)).await;
            }
        })
        .await
        .expect("stale projection enqueues a refresh independently of triage");
        blocker.rollback().await.unwrap();
    };
    let (triage, ()) = tokio::join!(
        api_get(app.clone(), &owner, "/api/v2/triage?limit=1"),
        dashboards
    );
    assert_eq!(triage.status(), StatusCode::OK);
    let overview = api_get(app.clone(), &owner, "/api/v2/ops/overview").await;
    assert_eq!(overview.status(), StatusCode::OK);
    assert_eq!(json_body(overview).await["data"]["api"]["ready"], true);
    app.state().close_pools().await;
}
