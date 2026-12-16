//! Live LISTEN path. The parent contracts still run with no direct route.
use super::*;
use crate::support::{
    app_with_config, hospital_app_database, json_body, Body, Request, ServiceExt,
};
use axum::http::header::{ETAG, IF_NONE_MATCH};
use axum::http::HeaderValue;
use hms_db::PgPool;
use tokio::net::TcpStream;
use tokio::sync::watch;

// This distinguishes two consecutive event deliveries from the three-second
// degraded sampler without imposing a microbenchmark target on shared CI.
const LIVE_TIMEOUT: Duration = Duration::from_secs(2);

async fn wait_for_listener(pool: &PgPool, connected: bool) {
    timeout(Duration::from_secs(12), async {
        loop {
            // Scope to this disposable clone. Never disconnect a DB backend or
            // inspect another application's SQL to simulate transport failure.
            let (sessions, listening): (i64, i64) = sqlx::query_as(
                r#"SELECT count(*), count(*) FILTER (
                     WHERE state = 'idle' AND query = 'LISTEN "hms_realtime_v2"')
                   FROM pg_stat_activity
                   WHERE datname = current_database()
                     AND application_name = 'hms-realtime-v2'"#,
            )
            .fetch_one(pool)
            .await
            .unwrap();
            assert!(sessions <= 1, "all sockets share a single listener");
            if connected && listening == 1 || !connected && sessions == 0 {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("listener reaches the expected state");
}

async fn subscribe(server: &Loopback, token: &str, mode: &str) -> Upgraded {
    let response = server
        .browser_request(mode, token, Some(TRUSTED_ORIGIN))
        .await;
    assert_eq!(response.status(), StatusCode::SWITCHING_PROTOCOLS);
    response.upgrade().await.unwrap()
}

async fn notification(socket: &mut Upgraded, facility: Uuid) -> i64 {
    let update = delta(
        socket,
        facility,
        "notifications.summary_updated",
        ":notifications",
    )
    .await;
    let encoded = serde_json::to_string(&update).unwrap();
    assert!(!encoded.contains("Synthetic"));
    assert!(!encoded.contains(&Uuid::from_u128(hms_db::provision::OWNER_USER_ID).to_string()));
    update.payload["version"].as_i64().unwrap()
}

#[tokio::test]
async fn direct_listener_shares_committed_updates_and_rechecks_each_subscriber() {
    let (mut config, database) = hospital_app_database();
    config.direct_database_url = Some(config.database_url.clone());
    let app = app_with_config(config, database).await;
    let server = Loopback::start(&app).await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let (first, _, _) = login(app.clone(), "owner@hms.local").await;
    let (second, _, _) = login(app.clone(), "owner@hms.local").await;
    let owner = access_claims(&first);
    assert!(owner.session_id != access_claims(&second).session_id);
    insert_fixture_notification(&pool, facility, owner.sub).await;

    let mode = "channel_kind=notifications&continuous=true";
    let mut a = subscribe(&server, &first, mode).await;
    let mut b = subscribe(&server, &second, mode).await;
    let a_version = notification(&mut a, facility).await;
    let b_version = notification(&mut b, facility).await;
    wait_for_listener(&pool, true).await;

    // A change for another recipient must not publish this recipient's
    // simultaneous uncommitted update, even if it wakes the same projection.
    let mut tx = pool.begin().await.unwrap();
    let changed = sqlx::query(
        "UPDATE notifications SET read_at = clock_timestamp()
         WHERE facility_id = $1 AND recipient_user_id = $2 AND read_at IS NULL",
    )
    .bind(facility)
    .bind(owner.sub)
    .execute(&mut *tx)
    .await
    .unwrap();
    assert!(changed.rows_affected() > 0);
    let other = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    insert_fixture_notification(&pool, facility, other).await;
    assert!(
        timeout(Duration::from_millis(250), read_application_frame(&mut a))
            .await
            .is_err()
    );
    tx.rollback().await.unwrap();
    assert!(
        timeout(Duration::from_millis(250), read_application_frame(&mut b))
            .await
            .is_err()
    );

    insert_fixture_notification(&pool, facility, owner.sub).await;
    let (next_a, next_b) = timeout(LIVE_TIMEOUT, async {
        tokio::join!(
            notification(&mut a, facility),
            notification(&mut b, facility)
        )
    })
    .await
    .expect("one committed change wakes both sockets before the next sampler tick");
    assert!(next_a > a_version && next_b > b_version);

    // The shared source cannot grant rights to a revoked session. The other
    // session for the same account still has the right to this update.
    sqlx::query("UPDATE refresh_sessions SET revoked_at = clock_timestamp() WHERE session_id = $1")
        .bind(owner.session_id)
        .execute(&pool)
        .await
        .unwrap();
    insert_fixture_notification(&pool, facility, owner.sub).await;
    assert_closed(&mut a, 4003, LIVE_TIMEOUT).await;
    assert!(notification(&mut b, facility).await > next_b);

    sqlx::query("UPDATE users SET permission_version = permission_version + 1 WHERE id = $1")
        .bind(owner.sub)
        .execute(&pool)
        .await
        .unwrap();
    insert_fixture_notification(&pool, facility, owner.sub).await;
    assert_closed(&mut b, 4003, LIVE_TIMEOUT).await;
}

// Interrupt only the test's direct socket. Application and auth pools keep
// their own original connections, so degraded reads remain possible.
async fn interruptible_route(database_url: &str) -> (String, watch::Sender<bool>) {
    let mut url = reqwest::Url::parse(database_url).unwrap();
    assert!(url.host_str() == Some("127.0.0.1"));
    let port = url.port().unwrap_or(5432);
    let route = TcpListener::bind("127.0.0.1:0").await.unwrap();
    url.set_port(Some(route.local_addr().unwrap().port()))
        .unwrap();
    let (switch, mut online) = watch::channel(true);
    tokio::spawn(async move {
        loop {
            let (mut client, _) = tokio::select! {
                changed = online.changed() => {
                    if changed.is_err() { return; }
                    continue;
                }
                accepted = route.accept() => accepted.unwrap(),
            };
            if !*online.borrow() {
                continue;
            }
            let mut server = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            tokio::select! {
                changed = online.changed() => if changed.is_err() { return; },
                _ = tokio::io::copy_bidirectional(&mut client, &mut server) => {}
            }
        }
    });
    (url.into(), switch)
}

async fn revalidate_dashboard(
    app: &TestApp,
    token: &str,
    tag: Option<&HeaderValue>,
    expected: chrono::DateTime<chrono::Utc>,
) -> HeaderValue {
    let mut request = Request::get("/api/v2/dashboards/snapshot")
        .header(AUTHORIZATION, format!("Bearer {token}"));
    if let Some(previous) = tag {
        request = request.header(IF_NONE_MATCH, previous);
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let current = response.headers()[ETAG].clone();
    assert!(Some(&current) != tag);
    let body = json_body(response).await;
    let observed: chrono::DateTime<chrono::Utc> =
        serde_json::from_value(body["meta"]["generated_at"].clone()).unwrap();
    assert_eq!(observed, expected);
    current
}

#[tokio::test]
async fn dashboard_falls_back_during_listener_loss_and_resumes_on_the_same_socket() {
    let (mut config, database) = hospital_app_database();
    let (route, online) = interruptible_route(&config.database_url).await;
    config.direct_database_url = Some(route);
    let app = app_with_config(config, database).await;
    let server = Loopback::start(&app).await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let mut socket = subscribe(&server, &token, "channel_kind=dashboard&continuous=true").await;
    let event = "dashboard.projection_freshness";
    delta(&mut socket, facility, event, ":dashboard").await;
    wait_for_listener(&pool, true).await;

    let mut tag = None;
    for (connected, deadline) in [
        (true, LIVE_TIMEOUT),
        (false, EVENT_TIMEOUT),
        (true, LIVE_TIMEOUT),
    ] {
        if *online.borrow() != connected {
            online.send(connected).unwrap();
            wait_for_listener(&pool, connected).await;
        }
        let committed =
            dashboard::refresh_dashboard_projection(&pool, facility, DeploymentProfile::Hospital)
                .await
                .unwrap();
        let update = timeout(deadline, delta(&mut socket, facility, event, ":dashboard"))
            .await
            .expect("projection delivery follows current transport mode");
        let observed: chrono::DateTime<chrono::Utc> =
            serde_json::from_value(update.payload["occurred_at"].clone()).unwrap();
        assert_eq!(observed, committed.generated_at);
        // On both transports the signal must follow cache invalidation.
        // Revalidation with the last tag must see this commit immediately.
        tag = Some(revalidate_dashboard(&app, &token, tag.as_ref(), observed).await);
    }

    // The original network proof cannot be reused after reconnect.
    let current = hms_db::network::get_policy(&pool, facility).await.unwrap();
    hms_db::network::update_policy(
        &pool,
        hms_db::network::NetworkPolicyActor {
            facility_id: facility,
            user_id: None,
            request_id: None,
            reauth_deadline: None,
            auth_versions: None,
            session_id: None,
            active_profile: None,
            resolved_policy_version: None,
        },
        hms_domain::network::UpdateNetworkPolicyRequest {
            client_request_id: Uuid::new_v4(),
            expected_version: current.version,
            onsite_cidrs: vec!["192.0.2.0/24".into()],
            offsite_mode: hms_domain::network::NetworkOffsiteMode::Deny,
            reason: "Synthetic network change during active subscription".into(),
        },
        None,
    )
    .await
    .unwrap();
    dashboard::refresh_dashboard_projection(&pool, facility, DeploymentProfile::Hospital)
        .await
        .unwrap();
    assert_closed(&mut socket, 4003, LIVE_TIMEOUT).await;
}

#[tokio::test]
async fn ward_changes_without_a_placement_move_wake_the_board_without_task_content() {
    use hms_db::ward::{self, NewAdmission, NewNursingTask, NewWard};
    use hms_domain::ward::NursingTaskType;
    let (mut config, database) = hospital_app_database();
    config.direct_database_url = Some(config.database_url.clone());
    let app = app_with_config(config, database).await;
    let server = Loopback::start(&app).await;
    let pool = app.db_pool().await;
    let facility_id = app.state().facility_id();
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let actor_user_id = access_claims(&token).sub;
    let patient_id = Uuid::from_u128(hms_db::provision::PATIENT_ONE_ID);
    let ward_id = Uuid::new_v4();
    ward::create_ward(
        &pool,
        NewWard {
            id: ward_id,
            facility_id,
            code: "RT-TASK".into(),
            name: "Synthetic task ward".into(),
        },
    )
    .await
    .unwrap();
    let admission_case_id = Uuid::new_v4();
    ward::admit_patient(
        &pool,
        NewAdmission {
            id: admission_case_id,
            facility_id,
            patient_id,
            ward_id,
            bed_id: None,
            actor_user_id,
        },
    )
    .await
    .unwrap();

    let mode = format!("channel_kind=ward_board&ward_id={ward_id}&continuous=true");
    let mut socket = subscribe(&server, &token, &mode).await;
    let event = "ward_board.projection_freshness";
    delta(&mut socket, facility_id, event, ":ward_board").await;
    wait_for_listener(&pool, true).await;
    let task = NewNursingTask {
        id: Uuid::new_v4(),
        facility_id,
        admission_case_id,
        patient_id,
        ward_id,
        task_type: NursingTaskType::Observation,
        title: Some("Synthetic title".into()),
        instruction: Some("Synthetic instruction".into()),
        due_at: chrono::Utc::now(),
        assigned_to_user_id: Some(actor_user_id),
        actor_user_id,
    };
    for open in [true, false] {
        if open {
            ward::create_nursing_task(&pool, task.clone())
                .await
                .unwrap();
        } else {
            assert!(ward::cancel_nursing_task(&pool, facility_id, task.id)
                .await
                .unwrap()
                .is_some());
        }
        let change = timeout(
            LIVE_TIMEOUT,
            delta(&mut socket, facility_id, event, ":ward_board"),
        )
        .await
        .expect("task state changes wake the board immediately");
        let encoded = serde_json::to_string(&change).unwrap();
        assert!(!encoded.contains("Synthetic"));
        for id in [
            patient_id,
            ward_id,
            admission_case_id,
            actor_user_id,
            task.id,
        ] {
            assert!(!encoded.contains(&id.to_string()));
        }
    }
}

mod patches;
