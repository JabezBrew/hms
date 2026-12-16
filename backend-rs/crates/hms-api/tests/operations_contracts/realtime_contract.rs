use std::time::Duration;

use hms_db::dashboard::{self, NewNotification};
use hms_domain::auth::PatientDataVisibility;
use hms_domain::dashboard::{NotificationPriority, RealtimeMessage};
use hms_domain::deployment::{DeploymentProfile, FeatureKey, PermissionCode};
use hms_domain::laboratory::LabPriority;
use hms_domain::ward::WardStaffRoleCategory;
use reqwest::header::{
    AUTHORIZATION, CONNECTION, ORIGIN, SEC_WEBSOCKET_KEY, SEC_WEBSOCKET_PROTOCOL,
    SEC_WEBSOCKET_VERSION, UPGRADE,
};
use reqwest::{Client, Response, StatusCode, Upgraded};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;
use tokio::time::timeout;
use uuid::Uuid;

use crate::support::{
    access_claims, app, create_test_practitioner_for_user, grant_test_feature,
    grant_test_patient_visibility, grant_test_permission, login, TestApp,
};

const TRUSTED_ORIGIN: &str = "http://localhost:8080";
const PROTOCOL: &str = "hms.realtime.v2";
const EVENT_TIMEOUT: Duration = Duration::from_secs(7);

struct Loopback {
    url: String,
    server: JoinHandle<()>,
}

impl Loopback {
    async fn start(app: &TestApp) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let router = hms_api::app::build_app(app.state());
        let server = tokio::spawn(async move {
            axum::serve(
                listener,
                router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .await
            .unwrap();
        });
        Self {
            url: format!("http://{address}/api/v2/realtime/ws"),
            server,
        }
    }

    fn request(&self, mode: &str) -> reqwest::RequestBuilder {
        Client::new()
            .get(format!("{}?{mode}", self.url))
            .header(CONNECTION, "Upgrade")
            .header(UPGRADE, "websocket")
            .header(SEC_WEBSOCKET_KEY, "dGhlIHNhbXBsZSBub25jZQ==")
            .header(SEC_WEBSOCKET_VERSION, "13")
    }

    async fn browser_request(&self, mode: &str, token: &str, origin: Option<&str>) -> Response {
        let mut request = self.request(mode).header(
            SEC_WEBSOCKET_PROTOCOL,
            format!("{PROTOCOL}, hms.jwt, {token}"),
        );
        if let Some(origin) = origin {
            request = request.header(ORIGIN, origin);
        }
        request.send().await.unwrap()
    }
}

impl Drop for Loopback {
    fn drop(&mut self) {
        self.server.abort();
    }
}

async fn read_frame(socket: &mut Upgraded) -> std::io::Result<(u8, Vec<u8>)> {
    let mut header = [0u8; 2];
    socket.read_exact(&mut header).await?;
    assert_eq!(header[0] & 0xf0, 0x80, "unfragmented data frame");
    assert_eq!(header[1] & 0x80, 0, "server does not mask data frames");
    let size = match header[1] & 0x7f {
        126 => socket.read_u16().await? as usize,
        127 => panic!("test frames must be small"),
        size => usize::from(size),
    };
    assert!(size <= 4096);
    let mut payload = vec![0u8; size];
    socket.read_exact(&mut payload).await?;
    Ok((header[0] & 0x0f, payload))
}

async fn read_application_frame(socket: &mut Upgraded) -> std::io::Result<(u8, Vec<u8>)> {
    loop {
        let (opcode, payload) = read_frame(socket).await?;
        if opcode != 9 {
            return Ok((opcode, payload));
        }
        assert!(payload.len() <= 125);
        let mask = Uuid::new_v4().into_bytes();
        let mut response = vec![0x8a, 0x80 | payload.len() as u8];
        response.extend_from_slice(&mask[..4]);
        response.extend(
            payload
                .iter()
                .enumerate()
                .map(|(index, byte)| byte ^ mask[index % 4]),
        );
        socket.write_all(&response).await?;
    }
}

async fn delta(
    socket: &mut Upgraded,
    facility: Uuid,
    event: &str,
    channel: &str,
) -> RealtimeMessage {
    let (opcode, payload) = timeout(EVENT_TIMEOUT, read_application_frame(socket))
        .await
        .expect("delta arrives before the deadline")
        .expect("socket read succeeds");
    assert_eq!(opcode, 1);
    let message: RealtimeMessage = serde_json::from_slice(&payload).unwrap();
    assert_eq!(message.message_type, "delta");
    assert!(message.channel_name.starts_with("facility:"));
    assert!(message.channel_name.ends_with(channel));
    assert!(!message.channel_name.contains(&facility.to_string()));
    assert_eq!(message.payload["event_type"], event);
    assert_eq!(message.payload["facility_id"], facility.to_string());
    assert_eq!(message.payload["entity_id"], facility.to_string());
    assert_eq!(message.payload.as_object().unwrap().len(), 7);
    message
}

async fn assert_closed(socket: &mut Upgraded, code: u16, deadline: Duration) {
    let (opcode, payload) = timeout(deadline, read_application_frame(socket))
        .await
        .expect("close arrives before the deadline")
        .expect("socket read succeeds");
    assert_eq!(opcode, 8);
    assert!(payload.len() >= 2);
    assert_eq!(u16::from_be_bytes([payload[0], payload[1]]), code);
}

async fn insert_fixture_notification(
    pool: &hms_db::PgPool,
    facility_id: Uuid,
    recipient_user_id: Uuid,
) {
    dashboard::insert_notification(
        pool,
        NewNotification {
            id: Uuid::new_v4(),
            facility_id,
            recipient_user_id,
            notification_type: "synthetic.realtime".to_owned(),
            title: "Synthetic title is excluded from realtime".to_owned(),
            body: "Synthetic body is excluded from realtime".to_owned(),
            priority: NotificationPriority::Normal,
        },
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn browser_join_respects_origin_and_recipient_and_revokes_current_socket_before_delivery() {
    let app = app().await;
    let server = Loopback::start(&app).await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let (limited, _, _) = login(app.clone(), "limited@hms.local").await;
    let owner = access_claims(&token);
    let recipient = access_claims(&limited).sub;
    let mode = "channel_kind=notifications&continuous=true";

    assert_eq!(
        server
            .browser_request(mode, &token, Some("http://localhost:9000"))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        server.browser_request(mode, &token, None).await.status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        server.request(mode).send().await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        server
            .browser_request(mode, &limited, Some(TRUSTED_ORIGIN))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        server
            .browser_request(
                "channel_kind=ward_board&continuous=true",
                &token,
                Some(TRUSTED_ORIGIN)
            )
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    let response = server
        .browser_request(mode, &token, Some(TRUSTED_ORIGIN))
        .await;
    assert_eq!(response.status(), StatusCode::SWITCHING_PROTOCOLS);
    assert_eq!(response.headers()[SEC_WEBSOCKET_PROTOCOL], PROTOCOL);
    let mut socket = response.upgrade().await.unwrap();
    let initial = delta(
        &mut socket,
        facility,
        "notifications.summary_updated",
        ":notifications",
    )
    .await;

    insert_fixture_notification(&pool, facility, recipient).await;
    assert!(timeout(
        Duration::from_millis(3400),
        read_application_frame(&mut socket)
    )
    .await
    .is_err());

    insert_fixture_notification(&pool, facility, owner.sub).await;
    let update = delta(
        &mut socket,
        facility,
        "notifications.summary_updated",
        ":notifications",
    )
    .await;
    assert!(
        update.payload["version"].as_i64().unwrap() > initial.payload["version"].as_i64().unwrap()
    );
    assert_eq!(
        update.payload["changed_fields"],
        serde_json::json!(["unread"])
    );
    assert!(!serde_json::to_string(&update)
        .unwrap()
        .contains(&owner.sub.to_string()));

    sqlx::query("UPDATE users SET permission_version = permission_version + 1 WHERE id = $1")
        .bind(owner.sub)
        .execute(&pool)
        .await
        .unwrap();
    insert_fixture_notification(&pool, facility, owner.sub).await;
    assert_closed(&mut socket, 4003, EVENT_TIMEOUT).await;
    assert_eq!(
        server
            .browser_request(mode, &token, Some(TRUSTED_ORIGIN))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn live_native_join_delivers_committed_projection_and_keeps_legacy_one_shot() {
    let app = app().await;
    let server = Loopback::start(&app).await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let connect = |mode| {
        server
            .request(mode)
            .header(AUTHORIZATION, format!("Bearer {token}"))
    };

    let response = connect("channel_kind=dashboard").send().await.unwrap();
    assert_eq!(response.status(), StatusCode::SWITCHING_PROTOCOLS);
    let mut legacy = response.upgrade().await.unwrap();
    delta(
        &mut legacy,
        facility,
        "dashboard.projection_freshness",
        ":dashboard",
    )
    .await;
    let termination = timeout(EVENT_TIMEOUT, read_frame(&mut legacy))
        .await
        .unwrap();
    assert!(termination.is_err() || termination.unwrap().0 == 8);

    let response = connect("channel_kind=dashboard&continuous=true")
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::SWITCHING_PROTOCOLS);
    let mut socket = response.upgrade().await.unwrap();
    let initial = delta(
        &mut socket,
        facility,
        "dashboard.projection_freshness",
        ":dashboard",
    )
    .await;
    let committed =
        dashboard::refresh_dashboard_projection(&pool, facility, DeploymentProfile::Hospital)
            .await
            .unwrap();
    let update = delta(
        &mut socket,
        facility,
        "dashboard.projection_freshness",
        ":dashboard",
    )
    .await;
    assert!(
        update.payload["version"].as_i64().unwrap() > initial.payload["version"].as_i64().unwrap()
    );
    let observed: chrono::DateTime<chrono::Utc> =
        serde_json::from_value(update.payload["occurred_at"].clone()).unwrap();
    assert_eq!(observed, committed.generated_at);

    sqlx::query("UPDATE refresh_sessions SET revoked_at = clock_timestamp() WHERE session_id = $1")
        .bind(access_claims(&token).session_id)
        .execute(&pool)
        .await
        .unwrap();
    // With a stable source, only heartbeat authorization detects the revocation.
    assert_closed(&mut socket, 4003, Duration::from_secs(18)).await;
}

#[tokio::test]
async fn ward_stream_requires_current_exact_ward_assignment() {
    use hms_db::ward::{self, NewAdmission, NewWard, NewWardStaffAssignment};

    let app = app().await;
    let server = Loopback::start(&app).await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let owner = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let (limited, _, _) = login(app.clone(), "limited@hms.local").await;
    let worker = access_claims(&limited).sub;
    grant_test_permission(&app, worker, PermissionCode::WardView).await;
    grant_test_permission(&app, worker, PermissionCode::PatientDemographicsView).await;
    grant_test_feature(&app, worker, FeatureKey::Wards).await;
    grant_test_patient_visibility(&app, worker, PatientDataVisibility::Demographics).await;
    let practitioner =
        create_test_practitioner_for_user(&app, worker, "RT-WARD-1", "RT-WARD-1").await;
    let (token, _, _) = login(app.clone(), "limited@hms.local").await;

    let ward_id = Uuid::new_v4();
    ward::create_ward(
        &pool,
        NewWard {
            id: ward_id,
            facility_id: facility,
            code: "REALTIME-TEST".into(),
            name: "Synthetic realtime ward".into(),
        },
    )
    .await
    .unwrap();
    let mode = format!("channel_kind=ward_board&ward_id={ward_id}&continuous=true");
    assert_eq!(
        server
            .browser_request(&mode, &token, Some(TRUSTED_ORIGIN))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );

    let assignment = Uuid::new_v4();
    ward::create_ward_staff_assignment(
        &pool,
        NewWardStaffAssignment {
            id: assignment,
            facility_id: facility,
            ward_id,
            practitioner_id: practitioner,
            role_code: "attending_physician".into(),
            role_name: "Attending Physician".into(),
            role_category: WardStaffRoleCategory::Medical,
            is_active: true,
            is_primary: false,
            actor_user_id: owner,
        },
    )
    .await
    .unwrap()
    .expect("assignment is created");
    let response = server
        .browser_request(&mode, &token, Some(TRUSTED_ORIGIN))
        .await;
    assert_eq!(response.status(), StatusCode::SWITCHING_PROTOCOLS);
    let mut socket = response.upgrade().await.unwrap();
    delta(
        &mut socket,
        facility,
        "ward_board.projection_freshness",
        ":ward_board",
    )
    .await;

    let patient: Uuid = sqlx::query_scalar(
        "SELECT p.id FROM patients p WHERE p.facility_id = $1
         AND NOT EXISTS (SELECT 1 FROM admission_cases a WHERE a.facility_id = $1
           AND a.patient_id = p.id AND a.status IN ('admitted','discharge_pending'))
         ORDER BY p.id LIMIT 1",
    )
    .bind(facility)
    .fetch_one(&pool)
    .await
    .unwrap();
    let admission = Uuid::new_v4();
    ward::admit_patient(
        &pool,
        NewAdmission {
            id: admission,
            facility_id: facility,
            patient_id: patient,
            ward_id,
            bed_id: None,
            actor_user_id: owner,
        },
    )
    .await
    .unwrap();
    let update = delta(
        &mut socket,
        facility,
        "ward_board.projection_freshness",
        ":ward_board",
    )
    .await;
    assert_eq!(
        update.payload["changed_fields"],
        serde_json::json!(["placement_revision"])
    );
    let envelope = serde_json::to_string(&update).unwrap();
    for id in [admission, ward_id, patient] {
        assert!(!envelope.contains(&id.to_string()));
    }
    ward::deactivate_ward_staff_assignment(&pool, facility, assignment, owner)
        .await
        .unwrap();
    assert_closed(&mut socket, 4003, Duration::from_secs(18)).await;
    assert_eq!(
        server
            .browser_request(&mode, &token, Some(TRUSTED_ORIGIN))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn laboratory_stream_is_bound_to_exact_authorized_order() {
    use hms_db::laboratory::{self, NewLabOrder};
    use hms_db::provision::{DEFAULT_LAB_TEST_FBC_ID, PATIENT_ONE_ID};

    let app = app().await;
    let server = Loopback::start(&app).await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let patient = Uuid::from_u128(PATIENT_ONE_ID);
    let (owner, _, _) = login(app.clone(), "owner@hms.local").await;
    let (limited, _, _) = login(app.clone(), "limited@hms.local").await;
    let actor = access_claims(&owner).sub;
    let order = Uuid::new_v4();
    let other = Uuid::new_v4();
    for id in [order, other] {
        laboratory::create_order(
            &pool,
            NewLabOrder {
                id,
                facility_id: facility,
                patient_id: patient,
                encounter_id: None,
                visit_id: None,
                test_ids: vec![Uuid::from_u128(DEFAULT_LAB_TEST_FBC_ID)],
                panel_ids: Vec::new(),
                priority: LabPriority::Routine,
                actor_user_id: actor,
            },
        )
        .await
        .unwrap();
    }
    let mode = format!("channel_kind=laboratory&order_id={order}&continuous=true");
    assert_eq!(
        server
            .browser_request(&mode, &limited, Some(TRUSTED_ORIGIN))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    let absent = format!(
        "channel_kind=laboratory&order_id={}&continuous=true",
        Uuid::new_v4()
    );
    assert_eq!(
        server
            .browser_request(&absent, &owner, Some(TRUSTED_ORIGIN))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    let response = server
        .browser_request(&mode, &owner, Some(TRUSTED_ORIGIN))
        .await;
    assert_eq!(response.status(), StatusCode::SWITCHING_PROTOCOLS);
    let mut socket = response.upgrade().await.unwrap();
    delta(
        &mut socket,
        facility,
        "laboratory.order_status_summary_updated",
        ":laboratory",
    )
    .await;

    laboratory::cancel_order(&pool, facility, other, actor, None)
        .await
        .unwrap();
    assert!(timeout(
        Duration::from_millis(3400),
        read_application_frame(&mut socket)
    )
    .await
    .is_err());

    laboratory::cancel_order(&pool, facility, order, actor, None)
        .await
        .unwrap();
    let update = delta(
        &mut socket,
        facility,
        "laboratory.order_status_summary_updated",
        ":laboratory",
    )
    .await;
    assert_eq!(
        update.payload["changed_fields"],
        serde_json::json!(["status"])
    );
    let envelope = serde_json::to_string(&update).unwrap();
    assert!(!envelope.contains("cancelled"));
    for id in [order, other, patient] {
        assert!(!envelope.contains(&id.to_string()));
    }
}

mod direct;
