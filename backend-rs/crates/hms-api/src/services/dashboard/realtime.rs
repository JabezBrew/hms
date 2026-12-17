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
use hms_db::realtime::{Listener, Wakeup};
use hms_domain::dashboard::{RealtimeChannelKind, RealtimeMessage};
use hms_domain::deployment::DeploymentProfile;
use tokio::sync::{broadcast, watch};
use tokio::time::{self, Instant, MissedTickBehavior};
use uuid::Uuid;

use super::{initial_realtime_delta, require_realtime_access, DashboardService};
use crate::error::ApiError;
use crate::extractors;
use crate::middleware::request_id::RequestId;
use crate::network_access;
use crate::state::{AppState, WeakAppState};

mod patches;

pub(crate) const ROUTE: &str = "/api/v2/realtime/ws";
pub(crate) const PROTOCOL: &str = "hms.realtime.v2";
const MAX_TOKEN_BYTES: usize = 8 * 1024;
const MAX_CONNECTIONS: usize = 128;
const MAX_SESSION_CONNECTIONS: usize = 4;
const SAMPLE_INTERVAL: Duration = Duration::from_secs(3);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const COALESCE_WINDOW: Duration = Duration::from_millis(5);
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
    pub(crate) async fn authorize_snapshot(
        &self,
        state: &AppState,
        kind: RealtimeChannelKind,
    ) -> Result<RequestContext, ApiError> {
        time::timeout(DB_TIMEOUT, async {
            let resolved = extractors::resolve_request(&self.0, state).await?;
            network_access::enforce(&resolved.network.decision, &Method::GET)?;
            require_realtime_access(&resolved.context, state.facility_id(), kind)?;
            Ok(resolved.context)
        })
        .await
        .map_err(|_| ApiError::unauthorized())?
    }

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

/// One retained committed value per authorized projection. The broadcast
/// carries no data. A slow subscriber always takes the latest value, even
/// after overflowing the one-slot channel.
struct Source {
    sample: Mutex<Sample>,
    updates: broadcast::Sender<()>,
}

impl Default for Source {
    fn default() -> Self {
        Self {
            sample: Mutex::new(Sample::Pending),
            updates: broadcast::channel(1).0,
        }
    }
}

impl Source {
    fn snapshot(&self, receiver: &mut broadcast::Receiver<()>) -> Sample {
        let sample = self.sample.lock().expect("realtime sample mutex");
        // Publication uses the same lock, so a new revision cannot fall in
        // the gap between observing the current value and joining the tail.
        *receiver = receiver.resubscribe();
        sample.clone()
    }

    fn pending(&self) -> bool {
        matches!(
            *self.sample.lock().expect("realtime sample mutex"),
            Sample::Pending
        )
    }
}

// A watch channel retains one counter per family. Reading them before each
// batch coalesces bursts without losing changes committed during that batch.
#[derive(Clone, Copy, Default)]
struct Changes {
    connected: bool,
    generation: u64,
    dashboard: u64,
    notifications: u64,
    ward: u64,
    laboratory: u64,
}

impl Changes {
    fn connection(&mut self, connected: bool) {
        self.connected = connected;
        self.generation = self.generation.wrapping_add(1);
    }

    fn wake(&mut self, hint: Wakeup) {
        let counter = match hint {
            Wakeup::Dashboard => &mut self.dashboard,
            Wakeup::Notifications => &mut self.notifications,
            Wakeup::Ward => &mut self.ward,
            Wakeup::Laboratory => &mut self.laboratory,
        };
        *counter = counter.wrapping_add(1);
    }

    fn changed(&self, previous: &Self, scope: ProjectionScope) -> bool {
        self.generation != previous.generation
            || match scope {
                ProjectionScope::Dashboard(_) => self.dashboard != previous.dashboard,
                ProjectionScope::Notifications(_) => self.notifications != previous.notifications,
                ProjectionScope::Ward(_) => self.ward != previous.ward,
                ProjectionScope::Laboratory { .. } => self.laboratory != previous.laboratory,
            }
    }
}

#[derive(Default)]
struct Registry {
    connections: usize,
    per_session: HashMap<Uuid, usize>,
    sources: HashMap<ProjectionScope, Arc<Source>>,
}

pub(crate) struct Hub {
    registry: Mutex<Registry>,
    membership: watch::Sender<usize>,
    start_sampler: Once,
}

impl Default for Hub {
    fn default() -> Self {
        Self {
            registry: Mutex::default(),
            membership: watch::channel(0).0,
            start_sampler: Once::new(),
        }
    }
}

pub(crate) struct StreamLease {
    hub: Arc<Hub>,
    session_id: Uuid,
    scope: ProjectionScope,
    source: Arc<Source>,
    receiver: Option<broadcast::Receiver<()>>,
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
            .is_some_and(|source| source.updates.receiver_count() == 0)
        {
            registry.sources.remove(&self.scope);
            if registry.sources.is_empty() {
                self.hub.membership.send_replace(0);
            }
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
        let first = !registry.sources.contains_key(&scope);
        let source = registry.sources.entry(scope).or_default().clone();
        let receiver = source.updates.subscribe();
        if first {
            self.membership.send_replace(registry.sources.len());
        }
        drop(registry);

        self.start_sampler.call_once(|| {
            tokio::spawn(Self::drive(state.downgrade(), self.membership.subscribe()));
        });
        Ok(StreamLease {
            hub: Arc::clone(self),
            session_id: ctx.session_id,
            scope,
            source,
            receiver: Some(receiver),
        })
    }

    // Only one driver per AppState. No strong state, listener, or DB pool
    // survives the final disconnect while waiting for another subscription.
    async fn drive(weak: WeakAppState, mut membership: watch::Receiver<usize>) {
        loop {
            if membership.wait_for(|count| *count > 0).await.is_err() {
                return;
            }
            let Some(state) = weak.upgrade() else { return };
            let hub = state.realtime_hub();
            let outcome = hub
                .run_sampler(async {
                    let (tx, rx) = watch::channel(Changes::default());
                    tokio::select! {
                        _ = Self::listen(&state, tx) => {},
                        _ = hub.sample_loop(&state, &mut membership, rx) => {},
                    }
                })
                .await;
            if outcome.is_err() {
                // This is the sole driver. Do not spin on a persistent fault
                // or hold the database pool open while waiting to restart.
                drop(state);
                time::sleep(SAMPLE_INTERVAL).await;
            }
        }
    }

    async fn run_sampler(
        &self,
        operation: impl std::future::Future<Output = ()>,
    ) -> Result<(), hms_observability::TaskPanicked> {
        let outcome = hms_observability::isolate_task(operation).await;
        if outcome.is_err() {
            // A heartbeat alone must not keep a stale stream alive. Wake old
            // leases with Unavailable (1013) and require a fresh authorized
            // join. Keep their capacity charged until the sockets close.
            let mut registry = self.registry.lock().expect("realtime registry mutex");
            for (_, source) in registry.sources.drain() {
                // Publication may have unwound while holding this lock. Only
                // overwrite the old value, never read or republish it.
                let mut sample = source.sample.lock().unwrap_or_else(|err| err.into_inner());
                *sample = Sample::Unavailable;
                source.sample.clear_poison();
                let _ = source.updates.send(());
            }
            self.membership.send_replace(0);
        }
        outcome
    }

    async fn listen(state: &AppState, tx: watch::Sender<Changes>) {
        let Some(url) = state.direct_database_url() else {
            return std::future::pending().await;
        };
        loop {
            let connect = Listener::connect(url, state.facility_id(), state.db_pool());
            if let Ok(Ok(mut listener)) = time::timeout(CONNECT_TIMEOUT, connect).await {
                // Re-read after LISTEN has committed to close any coverage gap.
                tx.send_modify(|changes| changes.connection(true));
                while let Ok(hint) = listener.recv().await {
                    tx.send_modify(|changes| changes.wake(hint));
                    tokio::task::yield_now().await;
                }
                tx.send_modify(|changes| changes.connection(false));
            }
            time::sleep(SAMPLE_INTERVAL).await;
        }
    }

    async fn sample_loop(
        &self,
        state: &AppState,
        membership: &mut watch::Receiver<usize>,
        mut hints: watch::Receiver<Changes>,
    ) {
        let mut previous = Changes::default();
        let mut deadline = Instant::now();
        loop {
            if *membership.borrow_and_update() == 0 {
                return;
            }
            let current = *hints.borrow_and_update();
            let fallback = !current.connected && Instant::now() >= deadline;
            if fallback || previous.generation != current.generation {
                deadline = Instant::now() + SAMPLE_INTERVAL;
            }
            self.sample(state, |scope, source| {
                fallback || current.changed(&previous, scope) || source.pending()
            })
            .await;
            previous = current;

            tokio::select! {
                _ = membership.changed() => {},
                _ = time::sleep_until(deadline), if !current.connected => {},
                _ = hints.changed() => time::sleep(COALESCE_WINDOW).await,
            }
        }
    }

    async fn sample(&self, state: &AppState, include: impl Fn(ProjectionScope, &Source) -> bool) {
        let sources = self
            .registry
            .lock()
            .expect("realtime registry mutex")
            .sources
            .iter()
            .filter(|(scope, source)| include(**scope, source))
            .map(|(scope, source)| (*scope, Arc::clone(source)))
            .collect::<HashMap<_, _>>();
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

        let mut invalidated_dashboard = false;
        let mut invalidated_ward = false;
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
            // A worker or a different API instance can commit a newer
            // revision while this instance still holds old conditional bytes.
            publish_sample(&source, revision, || match scope {
                ProjectionScope::Dashboard(_) if !invalidated_dashboard => {
                    state.invalidate_dashboard_projection_cache();
                    invalidated_dashboard = true;
                }
                ProjectionScope::Ward(_) if !invalidated_ward => {
                    state.invalidate_ward_board_cache();
                    invalidated_ward = true;
                }
                _ => {}
            });
        }
    }
}

fn publish_sample(source: &Source, revision: Option<Revision>, before_publish: impl FnOnce()) {
    let mut sample = source.sample.lock().expect("realtime sample mutex");
    let next = match (&*sample, revision) {
        (Sample::Ready { revision, .. }, Some(next)) if *revision == next => return,
        (Sample::Unavailable, None) => return,
        (_, Some(revision)) => {
            let occurred_at = match revision {
                Revision::Dashboard(Some(generated_at)) => generated_at,
                Revision::Laboratory { updated_at, .. } => updated_at,
                _ => Utc::now(),
            };
            Sample::Ready {
                revision,
                occurred_at,
            }
        }
        (_, None) => Sample::Unavailable,
    };
    before_publish();
    *sample = next;
    let _ = source.updates.send(());
}

pub(crate) async fn run_stream(
    mut socket: WebSocket,
    service: DashboardService,
    replay: AuthorizationReplay,
    mut lease: StreamLease,
    initial: super::PreparedRealtimeStream,
    target: Target,
    allow_patches: bool,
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
    let mut cursor = patches::Cursor::default();
    let receiver = lease.receiver.as_mut().expect("active realtime receiver");
    let mut next = Some(lease.source.snapshot(receiver));

    loop {
        if let Some(sample) = next.take() {
            match sample {
                Sample::Pending => {}
                Sample::Unavailable => {
                    close(&mut socket, 1013, "Realtime unavailable").await;
                    break;
                }
                Sample::Ready {
                    occurred_at,
                    revision,
                } => {
                    let Ok(ctx) = replay.authorize(&service.state, target).await else {
                        close(&mut socket, 4003, "Authorization ended").await;
                        break;
                    };
                    let mut update = if allow_patches {
                        cursor
                            .observe(&service.state, &ctx, target, revision, occurred_at)
                            .await
                    } else {
                        None
                    };
                    if !receiver.is_empty() {
                        // A newer commit arrived during authorization or projection.
                        // Reconcile via HTTP and rebuild the comparison point.
                        cursor = patches::Cursor::default();
                        update = None;
                    }
                    let Some(remaining) = authorization_remaining(&ctx) else {
                        close(&mut socket, 4003, "Authorization ended").await;
                        break;
                    };
                    let previous_version = version;
                    version = (version + 1).max(Utc::now().timestamp_millis());
                    let frame = live_delta(
                        &ctx,
                        &initial,
                        previous_version,
                        version,
                        occurred_at,
                        update,
                    );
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
            changed = receiver.recv() => {
                match changed {
                    Err(broadcast::error::RecvError::Closed) => break,
                    Err(broadcast::error::RecvError::Lagged(_)) => cursor = patches::Cursor::default(),
                    Ok(()) => {}
                }
                next = Some(lease.source.snapshot(receiver));
            }
        }
    }
    let _ = time::timeout(DB_TIMEOUT, service.audit_realtime_close(subscription)).await;
}

pub(crate) fn authorization_remaining(ctx: &RequestContext) -> Option<Duration> {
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
    previous_version: i64,
    version: i64,
    occurred_at: DateTime<Utc>,
    update: Option<patches::Patch>,
) -> Result<String, ApiError> {
    let payload = if let Some(update) = update {
        update.payload(ctx.facility_id, previous_version, version, occurred_at)?
    } else {
        serde_json::to_value(initial_realtime_delta(
            ctx.facility_id,
            initial.channel_kind,
            true,
            version,
            occurred_at,
        )?)
        .map_err(|_| ApiError::conflict("realtime_delta_failed", "Realtime delta failed."))?
    };
    let message = RealtimeMessage {
        message_type: "delta".to_owned(),
        channel_name: initial.channel_name.clone(),
        generated_at: Utc::now(),
        payload,
    };
    serde_json::to_string(&message)
        .map_err(|_| ApiError::conflict("realtime_delta_failed", "Realtime delta failed."))
}

pub(crate) async fn send(socket: &mut WebSocket, message: Message, remaining: Duration) -> bool {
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
    fn coalesced_wakeups_survive_sampling_and_reconnects() {
        let recipient = ProjectionScope::Notifications(Uuid::new_v4());
        let ward = ProjectionScope::Ward(Uuid::new_v4());
        let lab = ProjectionScope::Laboratory {
            order: Uuid::new_v4(),
            patient: Uuid::new_v4(),
        };
        let dashboard = ProjectionScope::Dashboard(DeploymentProfile::Hospital);
        let (tx, mut rx) = watch::channel(Changes::default());
        tx.send_modify(|c| c.connection(true));
        let initial = *rx.borrow_and_update();
        for _ in 0..200 {
            tx.send_modify(|c| c.wake(Wakeup::Notifications));
        }
        tx.send_modify(|c| c.wake(Wakeup::Ward));
        let in_flight = *rx.borrow_and_update();
        assert!(in_flight.changed(&initial, recipient));
        assert!(in_flight.changed(&initial, ward));
        assert!(!in_flight.changed(&initial, lab));
        assert!(!in_flight.changed(&initial, dashboard));

        tx.send_modify(|c| c.wake(Wakeup::Ward));
        assert!(rx.has_changed().unwrap());
        assert!(rx.borrow().changed(&in_flight, ward));
        assert!(!rx.borrow().changed(&in_flight, recipient));
        tx.send_modify(|c| c.connection(false));
        tx.send_modify(|c| c.connection(true));
        let restored = *rx.borrow_and_update();
        for scope in [recipient, ward, lab, dashboard] {
            assert!(restored.changed(&in_flight, scope));
            assert!(!restored.changed(&restored, scope));
        }
    }

    #[test]
    fn lagged_and_late_subscribers_take_the_latest_committed_revision() {
        let source = Source::default();
        let mut slow = source.updates.subscribe();
        let mut fast = source.updates.subscribe();
        assert!(source.pending());
        let mut invalidations = 0;
        let revision = |value: &str| Revision::Notifications(value.into());
        for value in ["first", "second", "latest"] {
            publish_sample(&source, Some(revision(value)), || invalidations += 1);
            assert!(fast.try_recv().is_ok());
            assert!(matches!(
                source.snapshot(&mut fast),
                Sample::Ready { revision: value_seen, .. } if value_seen == revision(value)
            ));
        }
        assert_eq!(invalidations, 3);
        assert!(!source.pending());
        assert!(matches!(
            slow.try_recv(),
            Err(broadcast::error::TryRecvError::Lagged(_))
        ));
        let mut late = source.updates.subscribe();
        for receiver in [&mut slow, &mut late] {
            assert!(matches!(
                source.snapshot(receiver),
                Sample::Ready { revision: value_seen, .. } if value_seen == revision("latest")
            ));
        }
        publish_sample(&source, Some(revision("latest")), || panic!("unchanged"));
        assert!(matches!(
            slow.try_recv(),
            Err(broadcast::error::TryRecvError::Empty)
        ));
        publish_sample(&source, None, || invalidations += 1);
        assert_eq!(invalidations, 4);
        assert!(matches!(source.snapshot(&mut slow), Sample::Unavailable));
    }

    #[tokio::test]
    async fn sampler_panic_retires_old_subscriptions_before_replacement() {
        let hub = Arc::new(Hub::default());
        let session_id = Uuid::new_v4();
        let scope = ProjectionScope::Notifications(Uuid::new_v4());
        let source = Arc::new(Source::default());
        publish_sample(&source, Some(Revision::Notifications("old".into())), || {});
        let mut lease = StreamLease {
            hub: Arc::clone(&hub),
            session_id,
            scope,
            source: source.clone(),
            receiver: Some(source.updates.subscribe()),
        };
        {
            let mut registry = hub.registry.lock().unwrap();
            registry.connections = 1;
            registry.per_session.insert(session_id, 1);
            registry.sources.insert(scope, source.clone());
            hub.membership.send_replace(1);
        }

        let result = hub
            .run_sampler(async {
                tokio::task::yield_now().await;
                publish_sample(&source, None, || panic!("synthetic publication failure"));
            })
            .await;
        assert!(result.is_err());
        let receiver = lease.receiver.as_mut().unwrap();
        assert!(receiver.try_recv().is_ok());
        assert!(matches!(source.snapshot(receiver), Sample::Unavailable));
        assert_eq!(*hub.membership.borrow(), 0);
        {
            let registry = hub.registry.lock().unwrap();
            assert!(registry.sources.is_empty());
            assert_eq!(registry.connections, 1);
            assert_eq!(registry.per_session.get(&session_id), Some(&1));
        }

        // The same scope cannot deliver later revisions to the old lease.
        let replacement = Arc::new(Source::default());
        let mut fresh = replacement.updates.subscribe();
        hub.run_sampler(async {
            publish_sample(
                &replacement,
                Some(Revision::Notifications("new".into())),
                || {},
            );
        })
        .await
        .unwrap();
        assert!(fresh.try_recv().is_ok());
        assert!(matches!(source.snapshot(receiver), Sample::Unavailable));
        drop(lease);
        assert_eq!(hub.registry.lock().unwrap().connections, 0);
    }

    #[test]
    fn concurrent_final_disconnects_release_the_subscription_source() {
        let hub = Arc::new(Hub::default());
        let session_id = Uuid::new_v4();
        let scope = ProjectionScope::Notifications(Uuid::new_v4());
        let source = Arc::new(Source::default());
        let first = source.updates.subscribe();
        let second = source.updates.subscribe();
        {
            let mut registry = hub.registry.lock().unwrap();
            registry.connections = 2;
            registry.per_session.insert(session_id, 2);
            registry.sources.insert(scope, Arc::clone(&source));
            hub.membership.send_replace(1);
        }

        let ready = Barrier::new(2);
        std::thread::scope(|threads| {
            for receiver in [first, second] {
                let lease = StreamLease {
                    hub: Arc::clone(&hub),
                    session_id,
                    scope,
                    source: Arc::clone(&source),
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
        assert_eq!(*hub.membership.borrow(), 0);
    }
}
