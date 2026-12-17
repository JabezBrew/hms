//! The browser's WAN indication never reaches Axum. Exercise the local API
//! behind a single trusted proxy, without claiming physical WAN isolation.
use crate::support::*;
use axum::{extract::ConnectInfo, http::request::Builder};
use hms_domain::network::{NetworkOffsiteMode, NetworkRanges, UpdateNetworkPolicyRequest};
use std::net::SocketAddr;

const LAN: &str = "192.168.42.20";
const OFFSITE: &str = "192.0.2.23";
const DECISION: &str = "/api/v2/auth/network-access";
const REGISTRY: &str = "/api/v2/patients?limit=20";
const BOARD: &str = "/api/v2/wards/board?limit=1";
const TRIAGE: &str = "/api/v2/triage?limit=1";
const CAPABILITIES: &str = "/api/v2/system/deployment-capabilities";

async fn send(
    app: &TestApp,
    client: &str,
    request: Builder,
    body: Body,
    expected: StatusCode,
) -> Value {
    let request = request
        .extension(ConnectInfo(
            "172.30.241.2:44000".parse::<SocketAddr>().unwrap(),
        ))
        .header("x-forwarded-for", client)
        .body(body)
        .expect("proxy request builds");
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), expected);
    json_body(response).await
}

async fn read(app: &TestApp, token: &str, client: &str, path: &str) -> Value {
    let request = Request::get(path).header(AUTHORIZATION, format!("Bearer {token}"));
    send(app, client, request, Body::empty(), StatusCode::OK).await["data"].take()
}

async fn assert_denied(app: &TestApp, token: &str, path: &str) {
    let request = Request::get(path).header(AUTHORIZATION, format!("Bearer {token}"));
    let error = send(app, LAN, request, Body::empty(), StatusCode::FORBIDDEN).await;
    assert!(error.get("data").is_none());
}

async fn install_lan_policy(app: &TestApp) {
    let pool = app.db_pool().await;
    let facility_id = app.state().facility_id();
    let current = hms_db::network::get_policy(&pool, facility_id)
        .await
        .unwrap();
    hms_db::network::update_policy(
        &pool,
        hms_db::network::NetworkPolicyActor {
            facility_id,
            user_id: None,
            request_id: None,
            reauth_deadline: None,
            auth_versions: None,
            session_id: None,
            active_profile: None,
            resolved_policy_version: None,
        },
        UpdateNetworkPolicyRequest {
            client_request_id: Uuid::new_v4(),
            expected_version: current.version,
            onsite_cidrs: vec!["192.168.42.0/24".into()],
            offsite_mode: NetworkOffsiteMode::Deny,
            reason: "Synthetic facility LAN".into(),
        },
        None,
    )
    .await
    .expect("operator publishes the facility LAN");
}

#[tokio::test]
async fn edge_lan_session_persists_changes_and_rechecks_network_access() {
    verify_lan_session(DeploymentProfile::Hospital).await;
}

#[tokio::test]
async fn outpatient_edge_lan_session_supports_emergency_without_inpatient_access() {
    verify_lan_session(DeploymentProfile::Clinic).await;
}

async fn verify_lan_session(profile: DeploymentProfile) {
    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "policy and patient changes require an isolated fixture"
    );
    let (mut config, database) = if profile == DeploymentProfile::Clinic {
        let database = Arc::new(hms_db::test_support::TestDatabase::create().unwrap());
        let mut config = Config::for_tests_with_database_url(database.database_url().to_owned());
        config.deployment_profile = profile;
        (config, database)
    } else {
        hospital_app_database()
    };
    config.trusted_proxy_cidrs = NetworkRanges::parse(&["172.30.241.2/32".into()], false).unwrap();
    let app = app_with_config(config.clone(), database.clone()).await;
    let owner = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    grant_test_patient_visibility(&app, owner, PatientDataVisibility::ClinicalSummary).await;
    if profile == DeploymentProfile::Clinic {
        // Staff authority alone cannot activate a facility service.
        grant_test_permission(&app, owner, PermissionCode::NursingTaskManage).await;
        grant_test_feature(&app, owner, FeatureKey::Emergency).await;
        enroll_owner_test_passkey(&app).await;
    }
    let (token, cookie, csrf) = login(app.clone(), "owner@hms.local").await;
    install_lan_policy(&app).await;

    let alive = send(
        &app,
        LAN,
        Request::get("/api/v2/health/alive"),
        Body::empty(),
        StatusCode::OK,
    )
    .await;
    assert!(alive["data"]["service"] == "hms-api" && alive["data"]["status"] == "alive");
    send(
        &app,
        LAN,
        Request::get(REGISTRY),
        Body::empty(),
        StatusCode::UNAUTHORIZED,
    )
    .await;
    let decision = read(&app, &token, LAN, DECISION).await;
    assert!(decision["classification"] == "onsite" && decision["provenance"] == "trusted_proxy");
    assert!(decision["access_allowed"] == true && decision["read_only"] == false);

    let registry = read(&app, &token, LAN, REGISTRY).await;
    // Select the owner's assigned fixture regardless of registry sort order.
    let id = Uuid::from_u128(hms_db::provision::PATIENT_ONE_ID).to_string();
    assert!(registry
        .as_array()
        .is_some_and(|rows| rows.iter().any(|row| row["id"] == id)));
    let patient = format!("/api/v2/patients/{id}");
    let chronicle = format!("{patient}/chronicle?limit=1");
    let startup = read(&app, &token, LAN, &chronicle).await;
    assert!(startup["patient"]["id"] == id && startup["patient"]["first_name"] != "Synthetic");
    if profile == DeploymentProfile::Clinic {
        assert_denied(&app, &token, TRIAGE).await;
        assert_denied(&app, &token, BOARD).await;
        let request = Request::patch("/api/v2/admin/features/emergency")
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .header("content-type", "application/json");
        let body = Body::from(json!({"enabled": true}).to_string());
        send(&app, LAN, request, body, StatusCode::OK).await;
        assert_denied(&app, &token, BOARD).await;
    } else {
        let board = read(&app, &token, LAN, BOARD).await;
        assert!(board.as_array().is_some_and(|rows| rows.len() <= 1));
    }
    let triage = read(&app, &token, LAN, TRIAGE).await;
    assert!(triage.as_array().is_some_and(|rows| rows.len() <= 1));

    let patch = || {
        Request::patch(patient.as_str())
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .header("content-type", "application/json")
    };
    let change = |name: &str| Body::from(json!({"first_name": name}).to_string());
    let saved = send(&app, LAN, patch(), change("Synthetic"), StatusCode::OK).await;
    assert!(saved["data"]["first_name"] == "Synthetic");

    let visible = read(&app, &token, LAN, &chronicle).await;
    assert!(visible["patient"]["first_name"] == "Synthetic");

    // The proxy remains trusted but the network decision must change immediately.
    let denied = read(&app, &token, OFFSITE, DECISION).await;
    assert!(denied["access_allowed"] == false && denied["reason"] == "offsite_denied");
    let get = Request::get(chronicle.as_str()).header(AUTHORIZATION, format!("Bearer {token}"));
    for (request, body) in [(get, Body::empty()), (patch(), change("Rejected"))] {
        let error = send(&app, OFFSITE, request, body, StatusCode::FORBIDDEN).await;
        assert!(error["error"]["code"] == "network_access_denied" && error.get("data").is_none());
    }

    // A fresh router must read the committed change without reseeding.
    drop(app);
    config.auto_migrate = false;
    config.provision_baseline = false;
    config.search_index_rebuild_on_start = false;
    let app = app_with_config(config, database).await;
    let refresh = Request::post("/api/v2/auth/refresh")
        .header(COOKIE, cookie)
        .header("x-hms-csrf", csrf);
    let refreshed = send(&app, LAN, refresh, Body::empty(), StatusCode::OK).await;
    let token = refreshed["data"]["access_token"]
        .as_str()
        .expect("session refreshed");
    let current = read(&app, token, LAN, &chronicle).await;
    assert!(current["patient"]["id"] == id && current["patient"]["first_name"] == "Synthetic");
    let capabilities = read(&app, token, LAN, CAPABILITIES).await;
    assert_eq!(capabilities["deployment_profile"], json!(profile));
    assert_eq!(capabilities["features"]["emergency"], true);
    for service in ["wards", "admissions", "nursing"] {
        assert_eq!(
            capabilities["features"][service],
            profile == DeploymentProfile::Hospital
        );
    }
}
