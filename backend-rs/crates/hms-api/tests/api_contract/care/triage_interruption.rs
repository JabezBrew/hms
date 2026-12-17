use super::triage_handoff::{success, Handoff};
use super::*;
use axum::extract::ConnectInfo;
use hyper::server::conn::http1;
use hyper_util::rt::TokioIo;
use sha2::{Digest, Sha256};
use std::io::ErrorKind;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

// Fail the transport after the real router has returned success, before Hyper
// can write even the status line. Neither peer can outlive the bounded join.
async fn lose_acknowledgement(app: &TestApp, owner: &Actor, handoff: &Handoff) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = async {
        let (socket, peer) = listener.accept().await.unwrap();
        let service = hyper::service::service_fn(|mut request: Request<hyper::body::Incoming>| {
            request.extensions_mut().insert(ConnectInfo(peer));
            let dispatched = app.clone().oneshot(request.map(Body::new));
            async move {
                let response = dispatched.await.expect("handoff reaches the API");
                assert_eq!(response.status(), StatusCode::OK);
                Err::<axum::response::Response, _>(std::io::Error::from(
                    ErrorKind::ConnectionAborted,
                ))
            }
        });
        let result = http1::Builder::new()
            .serve_connection(TokioIo::new(socket), service)
            .await;
        assert!(
            result.is_err_and(|error| error.is_user()),
            "transport fault must fire"
        );
    };
    let client = async {
        let mut socket = TcpStream::connect(address).await.unwrap();
        let payload = handoff.booking.to_string();
        let request = format!(
            "POST {} HTTP/1.1\r\nHost: {address}\r\nAuthorization: {}\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
            handoff.path, owner.bearer(), payload.len()
        );
        socket.write_all(request.as_bytes()).await.unwrap();
        let read = socket.read(&mut [0; 1]).await;
        assert!(
            matches!(read, Ok(0))
                || read.is_err_and(|error| error.kind() == ErrorKind::ConnectionReset),
            "the caller must lose the connection without receiving any response bytes"
        );
    };
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        tokio::join!(server, client);
    })
    .await
    .expect("bounded loopback handoff");
}

#[tokio::test]
async fn lost_handoff_response_recovers_once_after_restart_and_rechecks_authority() {
    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "changing feature entitlements requires an isolated test database"
    );
    let (mut config, database) = hospital_app_database();
    let app = app_with_config(config.clone(), database.clone()).await;
    enroll_owner_test_passkey(&app).await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let handoff = Handoff::prepare(&app, &owner).await;
    let facility = app.state().facility_id();
    handoff
        .assert_counts(&app.db_pool().await, facility, 0)
        .await;
    lose_acknowledgement(&app, &owner, &handoff).await;
    app.state().close_pools().await;
    app.db_pool().await.close().await;
    drop(app);

    // Observe the committed result before any subsequent API startup or write.
    let observer = hms_db::connect(database.database_url())
        .await
        .unwrap_or_else(|_| panic!("independent database connection failed"));
    handoff.assert_counts(&observer, facility, 1).await;
    let appointment: Uuid = sqlx::query_scalar(
        "SELECT appointment_id FROM triage_clinic_handoffs
         WHERE facility_id=$1 AND patient_id=$2 AND triage_id=$3 AND visit_id=$4
           AND created_by_user_id=$5 AND command_key_hash=$6",
    )
    .bind(facility)
    .bind(handoff.patient_id)
    .bind(handoff.triage_id)
    .bind(handoff.visit_id)
    .bind(Uuid::from_u128(hms_db::provision::OWNER_USER_ID))
    .bind(Sha256::digest(handoff.request.as_bytes()).to_vec())
    .fetch_one(&observer)
    .await
    .expect("scoped handoff committed");

    config.auto_migrate = false;
    config.provision_baseline = false;
    config.search_index_rebuild_on_start = false;
    let reopened = app_with_config(config, database).await;
    let receipt = success(api_get(reopened.clone(), &owner, &handoff.receipt_path).await).await;
    handoff.assert_receipt(&receipt, facility, appointment);

    // Only after positive reconciliation, explicitly exercise same-key replay.
    let replay = success(
        api_post_json(
            reopened.clone(),
            &owner,
            &handoff.path,
            handoff.booking.clone(),
        )
        .await,
    )
    .await;
    assert!(
        replay["data"]
            == json!({
                "triage_id": handoff.triage_id,
                "visit_id": handoff.visit_id,
                "appointment_id": appointment
            })
    );
    handoff.assert_counts(&observer, facility, 1).await;

    // Withdraw authority through the normal admin route while this caller is warm.
    let withdrawn = success(
        api_patch_json(
            reopened.clone(),
            &owner,
            "/api/v2/admin/features/emergency",
            json!({"enabled":false}),
        )
        .await,
    )
    .await;
    assert!(withdrawn["data"]["feature"] == "emergency" && withdrawn["data"]["enabled"] == false);
    for denied in [
        api_get(reopened.clone(), &owner, &handoff.receipt_path).await,
        api_post_json(
            reopened.clone(),
            &owner,
            &handoff.path,
            handoff.booking.clone(),
        )
        .await,
    ] {
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);
        let error = json_body(denied).await;
        assert!(error["data"].is_null() && error["error"]["code"] == "feature_disabled");
    }
    handoff.assert_counts(&observer, facility, 1).await;
    observer.close().await;
}

// The browser may re-enter the guarded refresh path only on this exact
// pre-handler rejection. Check bytes, including field order, through Axum.
#[tokio::test]
async fn unauthenticated_handoff_challenge_echoes_the_exact_dispatch() {
    let dispatch = Uuid::new_v4().to_string();
    let request = Request::builder()
        .method(Method::POST)
        .uri(format!("/api/v2/triage/{}/clinic-handoff", Uuid::new_v4()))
        .header("x-request-id", dispatch.as_str())
        .header("content-type", "application/json")
        .body(Body::from("{}"))
        .unwrap();
    let response = app()
        .await
        .oneshot(request)
        .await
        .expect("challenge arrives");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(response.headers()["content-type"], "application/json");
    assert!(response.headers()["x-request-id"] == dispatch.as_str());
    let expected = format!(
        r#"{{"error":{{"code":"authentication_required","message":"Authentication is required.","details":{{}}}},"request_id":"{dispatch}"}}"#
    );
    assert!(
        text_body(response).await == expected,
        "unexpected challenge format"
    );
}
