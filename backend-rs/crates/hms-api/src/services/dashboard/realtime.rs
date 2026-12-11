use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex, Once};
use std::time::Duration;

use async_trait::async_trait;
use axum::extract::ws::{CloseFrame, Message, WebSocket};
use axum::extract::{ConnectInfo, FromRequestParts, MatchedPath};
use axum::http::header::{AUTHORIZATION, ORIGIN, SEC_WEBSOCKET_PROTOCOL};
use axum::http::request::Parts;
use axum::http::{HeaderValue, Method, Request};
use chrono::{DateTime, Utc};
use hms_access::RequestContext;
use hms_domain::dashboard::{RealtimeChannelKind, RealtimeMessage};
use hms_domain::deployment::DeploymentProfile;
use tokio::sync::watch;
use tokio::time::{self, Instant, MissedTickBehavior};
use uuid::Uuid;

use super::{initial_realtime_delta, require_realtime_access, DashboardService};
use crate::error::ApiError;
use crate::extractors;
use crate::middleware::request_id::RequestId;
use crate::network_access;
use crate::state::AppState;

pub(crate) const ROUTE: &str = "/api/v2/realtime/ws";
pub(crate) const PROTOCOL: &str = "hms.realtime.v2";
const MAX_TOKEN_BYTES: usize = 8 * 1024;
const MAX_CONNECTIONS: usize = 128;
const MAX_SESSION_CONNECTIONS: usize = 4;
const SAMPLE_INTERVAL: Duration = Duration::from_secs(3);
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);
const DB_TIMEOUT: Duration = Duration::from_secs(2);
const WRITE_TIMEOUT: Duration = Duration::from_secs(2);

/// Browser clients cannot set Authorization on the handshake. Accept a single,
/// origin-bound protocol credential on this route and run it through the same
/// auth and network middleware as a native client's Authorization header.
pub(crate) fn normalize_upgrade_auth(
    parts: &mut Parts,
    approved_origin: &str,
) -> Result<(), ApiError> {
    let mut origins = parts.headers.get_all(ORIGIN).iter();
    let origin = origins.next();
    let canonical_origin = reqwest::Url::parse(approved_origin)
        .ok()
        .map(|url| url.origin().ascii_serialization());
    if origins.next().is_some()
        || origin.is_some_and(|origin| {
            canonical_origin.is_none() || origin.to_str().ok() != canonical_origin.as_deref()
        })
    {
        return Err(ApiError::forbidden(
            "realtime_origin_denied",
            "This origin is not authorized for realtime connections.",
        ));
    }

    let mut protocols = parts.headers.get_all(SEC_WEBSOCKET_PROTOCOL).iter();
    let Some(protocol_header) = protocols.next() else {
        return Ok(());
    };
    let protocol_header = protocol_header
        .to_str()
        .map_err(|_| ApiError::unauthorized())?;
    let mut offered = protocol_header.split(',').map(str::trim);
    if offered.next() != Some(PROTOCOL) {
        return Ok(());
    }
    if protocols.next().is_some() {
        return Err(ApiError::unauthorized());
    }
    match (offered.next(), offered.next(), offered.next()) {
        (None, None, None) if parts.headers.contains_key(AUTHORIZATION) => Ok(()),
        (Some("hms.jwt"), Some(token), None)
            if origin.is_some()
                && !parts.headers.contains_key(AUTHORIZATION)
                && token.len() <= MAX_TOKEN_BYTES
                && !token.is_empty()
                && token.bytes().all(|byte| {
                    byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-')
                }) =>
        {
            let mut bearer = HeaderValue::from_str(&format!("Bearer {token}"))
                .map_err(|_| ApiError::unauthorized())?;
            bearer.set_sensitive(true);
            parts.headers.insert(AUTHORIZATION, bearer);
            // Never echo or retain the credential in the protocol negotiation.
            parts
                .headers
                .insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_static(PROTOCOL));
            Ok(())
        }
        _ => Err(ApiError::unauthorized()),
    }
}

/// Copy only the original bearer and trusted request provenance. The ordinary
/// extractor must obtain fresh authority instead of finding ResolvedRequest in
/// the upgrade's cached request extensions.
pub(crate) struct AuthorizationReplay(Parts);

#[async_trait]
impl FromRequestParts<AppState> for AuthorizationReplay {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &AppState) -> Result<Self, ApiError> {
        let mut replay = Request::new(()).into_parts().0;
        let mut bearer = parts
            .headers
            .get(AUTHORIZATION)
            .cloned()
            .ok_or_else(ApiError::unauthorized)?;
        bearer.set_sensitive(true);
        replay.headers.insert(AUTHORIZATION, bearer);
        for field in parts.headers.get_all("x-forwarded-for") {
            replay.headers.append("x-forwarded-for", field.clone());
        }
        if let Some(peer) = parts.extensions.get::<ConnectInfo<SocketAddr>>() {
            replay.extensions.insert(*peer);
        }
        if let Some(route) = parts.extensions.get::<MatchedPath>() {
            replay.extensions.insert(route.clone());
        }
        if let Some(id) = parts.extensions.get::<RequestId>() {
            replay.extensions.insert(id.clone());
        }
        Ok(Self(replay))
    }
}

impl AuthorizationReplay {
    async fn authorize(
        &self,
        state: &AppState,
        target: Target,
    ) -> Result<RequestContext, ApiError> {
        time::timeout(DB_TIMEOUT, async {
            let resolved = extractors::resolve_request(&self.0, state).await?;
            network_access::enforce(&resolved.network.decision, &Method::GET)?;
            target.authorize_current(state, &resolved.context).await?;
            Ok(resolved.context)
        })
        .await
        .map_err(|_| ApiError::unauthorized())?
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Target {
    Dashboard,
    Notifications,
    Ward(Uuid),
    Laboratory { order: Uuid, patient: Uuid },
}

impl Target {
    pub(crate) async fn authorize_selection(
        state: &AppState,
        ctx: &RequestContext,
        kind: RealtimeChannelKind,
        ward: Option<Uuid>,
        order: Option<Uuid>,
    ) -> Result<Self, ApiError> {
        time::timeout(DB_TIMEOUT, async {
            match (kind, ward, order) {
                (RealtimeChannelKind::Dashboard, None, None) => Ok(Self::Dashboard),
                (RealtimeChannelKind::Notifications, None, None) => Ok(Self::Notifications),
                (RealtimeChannelKind::WardBoard, Some(ward), None) => {
                    authorize_ward(state, ctx, ward).await?;
                    Ok(Self::Ward(ward))
                }
                (RealtimeChannelKind::Laboratory, None, Some(order)) => {
                    let patient = authorized_order_patient(state, ctx, order).await?;
                    Ok(Self::Laboratory { order, patient })
                }
                _ => Err(ApiError::bad_request(
                    "realtime_scope_invalid",
                    "Select a valid target for this realtime channel.",
                )),
            }
        })
        .await
        .map_err(|_| scope_denied())?
    }

    async fn authorize_current(
        self,
        state: &AppState,
        ctx: &RequestContext,
    ) -> Result<(), ApiError> {
        match self {
            Self::Dashboard => {
                require_realtime_access(ctx, state.facility_id(), RealtimeChannelKind::Dashboard)
            }
            Self::Notifications => require_realtime_access(
                ctx,
                state.facility_id(),
                RealtimeChannelKind::Notifications,
            ),
            Self::Ward(ward) => authorize_ward(state, ctx, ward).await,
            Self::Laboratory { order, patient } => {
                if authorized_order_patient(state, ctx, order).await? != patient {
                    return Err(scope_denied());
                }
                Ok(())
            }
        }
    }
}

async fn authorize_ward(
    state: &AppState,
    ctx: &RequestContext,
    ward: Uuid,
) -> Result<(), ApiError> {
    state
        .ward_services()
        .admission_cases()
        .authorize_board_scope(ctx, Some(ward))
        .await
        .map_err(|_| scope_denied())
}

async fn authorized_order_patient(
    state: &AppState,
    ctx: &RequestContext,
    order: Uuid,
) -> Result<Uuid, ApiError> {
    state
        .laboratory_services()
        .orders()
        .authorize_order_scope(ctx, order)
        .await
        .map(|context| context.patient_id)
        .map_err(|_| scope_denied())
}

fn scope_denied() -> ApiError {
    ApiError::forbidden(
        "realtime_scope_denied",
        "This realtime target is unavailable.",
    )
}

#[derive(Clone, Copy, Eq, Hash, PartialEq)]
enum ProjectionScope {
    Dashboard(DeploymentProfile),
    Notifications(Uuid),
    Ward(Uuid),
    Laboratory { order: Uuid, patient: Uuid },
}

#[derive(Clone, Eq, PartialEq)]
enum Revision {
    Dashboard(Option<DateTime<Utc>>),
    Notifications(String),
    Ward(String),
    Laboratory {
        status: String,
        updated_at: DateTime<Utc>,
    },
}

#[derive(Clone)]
enum Sample {
    Pending,
    Ready {
        revision: Revision,
        occurred_at: DateTime<Utc>,
    },
    Unavailable,
}

#[derive(Default)]
struct Registry {
    connections: usize,
    per_session: HashMap<Uuid, usize>,
    sources: HashMap<ProjectionScope, watch::Sender<Sample>>,
}

pub(crate) struct Hub {
    registry: Mutex<Registry>,
    start_sampler: Once,
}

impl Default for Hub {
    fn default() -> Self {
        Self {
            registry: Mutex::default(),
            start_sampler: Once::new(),
        }
    }
}

pub(crate) struct StreamLease {
    hub: Arc<Hub>,
    session_id: Uuid,
    scope: ProjectionScope,
    receiver: Option<watch::Receiver<Sample>>,
}

impl Drop for StreamLease {
    fn drop(&mut self) {
        let mut registry = self.hub.registry.lock().expect("realtime registry mutex");
        // Release this subscriber under the same lock used to admit or remove
        // scopes. Concurrent final drops cannot retain a source with no users.
        drop(self.receiver.take());
        registry.connections -= 1;
        if let Some(count) = registry.per_session.get_mut(&self.session_id) {
            *count -= 1;
            if *count == 0 {
                registry.per_session.remove(&self.session_id);
            }
        }
        if registry
            .sources
            .get(&self.scope)
            .is_some_and(|source| source.receiver_count() == 0)
        {
            registry.sources.remove(&self.scope);
        }
    }
}

impl Hub {
    pub(crate) fn join(
        self: &Arc<Self>,
        state: AppState,
        ctx: &RequestContext,
        target: Target,
    ) -> Result<StreamLease, ApiError> {
        let scope = match target {
            Target::Dashboard => ProjectionScope::Dashboard(ctx.active_profile),
            Target::Notifications => ProjectionScope::Notifications(ctx.user_id),
            Target::Ward(ward) => ProjectionScope::Ward(ward),
            Target::Laboratory { order, patient } => ProjectionScope::Laboratory { order, patient },
        };
        let mut registry = self.registry.lock().expect("realtime registry mutex");
        if registry.connections >= MAX_CONNECTIONS
            || registry
                .per_session
                .get(&ctx.session_id)
                .copied()
                .unwrap_or(0)
                >= MAX_SESSION_CONNECTIONS
        {
            return Err(ApiError::too_many_requests(
                "realtime_capacity",
                "Realtime connection capacity is temporarily unavailable.",
            ));
        }
        registry.connections += 1;
        *registry.per_session.entry(ctx.session_id).or_default() += 1;
        let receiver = registry
            .sources
            .entry(scope)
            .or_insert_with(|| watch::channel(Sample::Pending).0)
            .subscribe();
        drop(registry);

        self.start_sampler.call_once(|| {
            let hub = Arc::downgrade(self);
            tokio::spawn(async move {
                let mut interval = time::interval(SAMPLE_INTERVAL);
                interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
                loop {
                    interval.tick().await;
                    let Some(hub) = hub.upgrade() else { break };
                    hub.sample(&state).await;
                }
            });
        });
        Ok(StreamLease {
            hub: Arc::clone(self),
            session_id: ctx.session_id,
            scope,
            receiver: Some(receiver),
        })
    }

    async fn sample(&self, state: &AppState) {
        let sources = self
            .registry
            .lock()
            .expect("realtime registry mutex")
            .sources
            .clone();
        let has_dashboard = sources
            .keys()
            .any(|scope| matches!(scope, ProjectionScope::Dashboard(_)));
        let recipients: Vec<_> = sources
            .keys()
            .filter_map(|scope| match scope {
                ProjectionScope::Notifications(user) => Some(*user),
                _ => None,
            })
            .collect();
        let wards: Vec<_> = sources
            .keys()
            .filter_map(|scope| match scope {
                ProjectionScope::Ward(ward) => Some(*ward),
                _ => None,
            })
            .collect();
        let orders: Vec<_> = sources
            .keys()
            .filter_map(|scope| match scope {
                ProjectionScope::Laboratory { order, .. } => Some(*order),
                _ => None,
            })
            .collect();
        let (dashboard, notifications, wards, laboratory) = tokio::join!(
            async {
                if has_dashboard {
                    time::timeout(
                        DB_TIMEOUT,
                        hms_db::dashboard::realtime_dashboard_revision(
                            state.db_pool(),
                            state.facility_id(),
                        ),
                    )
                    .await
                    .ok()
                    .and_then(Result::ok)
                } else {
                    None
                }
            },
            async {
                if recipients.is_empty() {
                    return HashMap::new();
                }
                time::timeout(
                    DB_TIMEOUT,
                    hms_db::dashboard::realtime_notification_revisions(
                        state.db_pool(),
                        state.facility_id(),
                        &recipients,
                    ),
                )
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or_default()
                .into_iter()
                .collect::<HashMap<_, _>>()
            },
            async {
                if wards.is_empty() {
                    return HashMap::new();
                }
                time::timeout(
                    DB_TIMEOUT,
                    hms_db::dashboard::realtime_ward_placement_revisions(
                        state.db_pool(),
                        state.facility_id(),
                        &wards,
                    ),
                )
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or_default()
                .into_iter()
                .collect::<HashMap<_, _>>()
            },
            async {
                if orders.is_empty() {
                    return HashMap::new();
                }
                time::timeout(
                    DB_TIMEOUT,
                    hms_db::dashboard::realtime_laboratory_order_revisions(
                        state.db_pool(),
                        state.facility_id(),
                        &orders,
                    ),
                )
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or_default()
                .into_iter()
                .map(|(order, patient, status, updated_at)| {
                    (
                        (order, patient),
                        Revision::Laboratory { status, updated_at },
                    )
                })
                .collect::<HashMap<_, _>>()
            },
        );

        for (scope, source) in sources {
            let revision = match scope {
                ProjectionScope::Dashboard(profile) => dashboard.as_ref().map(|row| {
                    Revision::Dashboard(
                        row.filter(|(stored, _)| *stored == profile)
                            .map(|(_, revision)| revision),
                    )
                }),
                ProjectionScope::Notifications(user) => notifications
                    .get(&user)
                    .cloned()
                    .map(Revision::Notifications),
                ProjectionScope::Ward(ward) => wards.get(&ward).cloned().map(Revision::Ward),
                ProjectionScope::Laboratory { order, patient } => {
                    laboratory.get(&(order, patient)).cloned()
                }
            };
            publish_sample(&source, revision);
        }
    }
}

fn publish_sample(source: &watch::Sender<Sample>, revision: Option<Revision>) {
    source.send_if_modified(|sample| match (sample, revision) {
        (Sample::Ready { revision, .. }, Some(next)) if *revision == next => false,
        (Sample::Unavailable, None) => false,
        (sample, Some(revision)) => {
            let occurred_at = match revision {
                Revision::Dashboard(Some(generated_at)) => generated_at,
                Revision::Laboratory { updated_at, .. } => updated_at,
                _ => Utc::now(),
            };
            *sample = Sample::Ready {
                revision,
                occurred_at,
            };
            true
        }
        (sample, None) => {
            *sample = Sample::Unavailable;
            true
        }
    });
}

pub(crate) async fn run_stream(
    mut socket: WebSocket,
    service: DashboardService,
    replay: AuthorizationReplay,
    mut lease: StreamLease,
    initial: super::PreparedRealtimeStream,
    target: Target,
) {
    let authorized = replay.authorize(&service.state, target).await;
    let expiry = authorized
        .as_ref()
        .ok()
        .and_then(authorization_remaining)
        .map(|remaining| Instant::now() + remaining);
    let Some(expiry) = expiry else {
        close(&mut socket, 4003, "Authorization ended").await;
        return;
    };
    let subscription = time::timeout(
        DB_TIMEOUT,
        service.audit_realtime_open(initial.user_id, &initial.channel_name, initial.channel_kind),
    )
    .await
    .ok()
    .flatten();
    let Some(subscription) = subscription else {
        close(&mut socket, 1013, "Realtime unavailable").await;
        return;
    };

    let heartbeat_delay = Duration::from_millis(u64::from(lease.session_id.as_bytes()[0]) * 20);
    let mut heartbeat = time::interval_at(
        Instant::now() + HEARTBEAT_INTERVAL - heartbeat_delay,
        HEARTBEAT_INTERVAL,
    );
    heartbeat.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut outstanding_ping = None;
    let mut version: i64 = 0;
    let receiver = lease.receiver.as_mut().expect("active realtime receiver");
    let mut next = Some(receiver.borrow_and_update().clone());

    loop {
        if let Some(sample) = next.take() {
            match sample {
                Sample::Pending => {}
                Sample::Unavailable => {
                    close(&mut socket, 1013, "Realtime unavailable").await;
                    break;
                }
                Sample::Ready { occurred_at, .. } => {
                    let Ok(ctx) = replay.authorize(&service.state, target).await else {
                        close(&mut socket, 4003, "Authorization ended").await;
                        break;
                    };
                    let Some(remaining) = authorization_remaining(&ctx) else {
                        close(&mut socket, 4003, "Authorization ended").await;
                        break;
                    };
                    version = (version + 1).max(Utc::now().timestamp_millis());
                    let frame = live_delta(&ctx, &initial, version, occurred_at);
                    let Ok(text) = frame else { break };
                    let write_budget =
                        remaining.min(expiry.saturating_duration_since(Instant::now()));
                    if !send(&mut socket, Message::Text(text), write_budget).await {
                        break;
                    }
                }
            }
        }

        tokio::select! {
            biased;
            _ = time::sleep_until(expiry) => {
                close(&mut socket, 4003, "Authorization ended").await;
                break;
            }
            _ = heartbeat.tick() => {
                if outstanding_ping.is_some() {
                    break;
                }
                let Ok(ctx) = replay.authorize(&service.state, target).await else {
                    close(&mut socket, 4003, "Authorization ended").await;
                    break;
                };
                let Some(remaining) = authorization_remaining(&ctx) else {
                    close(&mut socket, 4003, "Authorization ended").await;
                    break;
                };
                let nonce = Uuid::new_v4().as_bytes().to_vec();
                let write_budget = remaining.min(expiry.saturating_duration_since(Instant::now()));
                if !send(&mut socket, Message::Ping(nonce.clone()), write_budget).await {
                    break;
                }
                outstanding_ping = Some(nonce);
            }
            received = socket.recv() => {
                match received {
                    Some(Ok(Message::Pong(value))) if outstanding_ping.as_ref() == Some(&value) => {
                        outstanding_ping = None;
                    }
                    Some(Ok(Message::Pong(_))) => {}
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(_)) => {
                        close(&mut socket, 1008, "Receive-only channel").await;
                        break;
                    }
                }
            }
            changed = receiver.changed() => {
                if changed.is_err() {
                    break;
                }
                next = Some(receiver.borrow_and_update().clone());
            }
        }
    }
    let _ = time::timeout(DB_TIMEOUT, service.audit_realtime_close(subscription)).await;
}

fn authorization_remaining(ctx: &RequestContext) -> Option<Duration> {
    let now = ctx.authorization_now()?;
    let remaining = ctx
        .authorization_deadline?
        .signed_duration_since(now)
        .to_std()
        .ok()?;
    (remaining > Duration::ZERO).then_some(remaining)
}

fn live_delta(
    ctx: &RequestContext,
    initial: &super::PreparedRealtimeStream,
    version: i64,
    occurred_at: DateTime<Utc>,
) -> Result<String, ApiError> {
    let payload = initial_realtime_delta(
        ctx.facility_id,
        initial.channel_kind,
        true,
        version,
        occurred_at,
    )?;
    let message = RealtimeMessage {
        message_type: "delta".to_owned(),
        channel_name: initial.channel_name.clone(),
        generated_at: Utc::now(),
        payload: serde_json::to_value(payload)
            .map_err(|_| ApiError::conflict("realtime_delta_failed", "Realtime delta failed."))?,
    };
    serde_json::to_string(&message)
        .map_err(|_| ApiError::conflict("realtime_delta_failed", "Realtime delta failed."))
}

async fn send(socket: &mut WebSocket, message: Message, remaining: Duration) -> bool {
    !remaining.is_zero()
        && matches!(
            time::timeout(remaining.min(WRITE_TIMEOUT), socket.send(message)).await,
            Ok(Ok(()))
        )
}

async fn close(socket: &mut WebSocket, code: u16, reason: &'static str) {
    let _ = send(
        socket,
        Message::Close(Some(CloseFrame {
            code,
            reason: reason.into(),
        })),
        WRITE_TIMEOUT,
    )
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;

    #[test]
    fn concurrent_final_disconnects_release_the_subscription_source() {
        let hub = Arc::new(Hub::default());
        let session_id = Uuid::new_v4();
        let scope = ProjectionScope::Notifications(Uuid::new_v4());
        let (source, first) = watch::channel(Sample::Pending);
        let second = source.subscribe();
        {
            let mut registry = hub.registry.lock().unwrap();
            registry.connections = 2;
            registry.per_session.insert(session_id, 2);
            registry.sources.insert(scope, source);
        }

        let ready = Barrier::new(2);
        std::thread::scope(|threads| {
            for receiver in [first, second] {
                let lease = StreamLease {
                    hub: Arc::clone(&hub),
                    session_id,
                    scope,
                    receiver: Some(receiver),
                };
                let ready = &ready;
                threads.spawn(move || {
                    ready.wait();
                    drop(lease);
                });
            }
        });

        let registry = hub.registry.lock().unwrap();
        assert_eq!(registry.connections, 0);
        assert!(registry.per_session.is_empty());
        assert!(registry.sources.is_empty());
    }
}
