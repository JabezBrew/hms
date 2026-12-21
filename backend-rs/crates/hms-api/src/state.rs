use std::collections::HashMap;
use std::fmt::Debug;
use std::hash::Hash;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock, Weak};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use argon2::{Argon2, PasswordHash, PasswordVerifier};
use chrono::{DateTime, Utc};
use hms_db::auth::assurance::FactorError;
use hms_db::auth::{
    NewAuthAuditEvent, NewRefreshSession, RequestContextAuthFacts, UserAccount, UserAuthVersions,
    UserSessionRow,
};
use hms_db::dashboard::DashboardProjectionRead;
use hms_db::pool::TimeoutPoolAlias;
use hms_db::provision::{generate_secret_token, hash_refresh_token, BaselineProvisioning};
use hms_db::search::{OmniSearchFilters, OmniSearchResult};
use hms_domain::auth::{
    ActiveAuthority, AuthUser, PatientDataVisibility, UpdateAuthProfileRequest,
};
use hms_domain::authorization_clock::AuthorizationClock;
use hms_domain::capabilities::{deployment_capabilities_from_features, DeploymentCapabilities};
use hms_domain::deployment::{DeploymentProfile, FeatureKey, NavigationManifest, PermissionCode};
use hms_domain::network::NetworkPolicy;
use hms_domain::patients::PatientAdministrativeStatus;
use hms_domain::search::SearchResourceType;
use hms_events::DomainEventKind;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::net::TcpStream;
use tokio::sync::{Mutex as TokioMutex, OnceCell, OwnedSemaphorePermit, Semaphore};
use tokio::time::{timeout, timeout_at};
use tracing::warn;
use uuid::Uuid;

use crate::auth::{issue_access_token, verify_access_token, AccessClaims};
use crate::config::{
    AccountSetupDeliveryMode, Config, DatabasePoolMode, OpsAuthMode, OpsPrometheusConfig,
};
use crate::middleware::admission::Admission;
use crate::ops_auth::{CloudflareAccessError, CloudflareAccessIdentity, CloudflareAccessVerifier};
use crate::passwords::hash_password;
use crate::response::CachedJsonBytes;
use crate::services::dashboard::{realtime::Hub, CachedDashboardProjection};
use crate::services::patients::CachedChronicleStartup;

const HOT_READ_CACHE_MAX_ENTRIES: usize = 1024;
const OMNI_SEARCH_CACHE_TTL: Duration = Duration::from_secs(30);
const DASHBOARD_PROJECTION_CACHE_TTL: Duration = Duration::from_secs(30);
const DASHBOARD_REFRESH_QUEUE_THROTTLE: Duration = Duration::from_secs(5);
const PATIENT_CHRONICLE_STARTUP_CACHE_TTL: Duration = Duration::from_secs(30);
const PATIENT_LIST_CACHE_TTL: Duration = Duration::from_secs(30);
const PHARMACY_DISPENSE_CACHE_TTL: Duration = Duration::from_secs(30);
const WARD_BOARD_CACHE_TTL: Duration = Duration::from_secs(30);
const HOT_READ_QUERY_SHAPE_WARMUP_TIMEOUT: Duration = Duration::from_secs(2);
const READINESS_TIMEOUT: Duration = Duration::from_millis(500);
const AUTH_CACHE_MAX_TTL: Duration = Duration::from_secs(30);
const PASSWORD_RESET_DELIVERY_MAX_CONCURRENCY: usize = 4;

#[derive(Clone)]
pub struct AppState {
    inner: Arc<AppStateInner>,
}

/// Background listeners may borrow the application for a sample without
/// extending its lifetime across idle waits.
#[derive(Clone)]
pub(crate) struct WeakAppState(Weak<AppStateInner>);

impl WeakAppState {
    pub(crate) fn upgrade(&self) -> Option<AppState> {
        self.0.upgrade().map(|inner| AppState { inner })
    }
}

struct AppStateInner {
    config: Config,
    started_at: DateTime<Utc>,
    facility_id: Uuid,
    pool: hms_db::PgPool,
    auth_pool: hms_db::PgPool,
    background_pool: hms_db::PgPool,
    readiness_probe: Mutex<Weak<ReadinessProbe>>,
    realtime_hub: Arc<Hub>,
    auth_cache: AuthCache,
    hot_read_cache: HotReadCache,
    password_work_limiter: Arc<Semaphore>,
    admission: Arc<Admission>,
    dashboard_refresh_gate: DashboardRefreshGate,
    cloudflare_access: Option<CloudflareAccessVerifier>,
    account_setup_deliveries: Mutex<Vec<AccountSetupDeliveryRecord>>,
    password_reset_deliveries: Mutex<Vec<PasswordResetDeliveryRecord>>,
    password_reset_delivery_limiter: Arc<Semaphore>,
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct AuthCacheKey {
    user_id: Uuid,
    session_id: Uuid,
    facility_id: Uuid,
    session_version: i64,
    permission_version: i64,
    active_profile: String,
}

impl AuthCacheKey {
    fn from_claims(claims: &AccessClaims) -> Self {
        Self {
            user_id: claims.sub,
            session_id: claims.session_id,
            facility_id: claims.facility_id,
            session_version: claims.session_version,
            permission_version: claims.permission_version,
            active_profile: claims.active_profile.clone(),
        }
    }

    fn from_user_account(user: &UserAccount, session_id: Uuid) -> Option<Self> {
        Some(Self {
            user_id: user.id,
            session_id,
            facility_id: user.facility_id,
            session_version: user.session_version,
            permission_version: user.permission_version,
            active_profile: deployment_profile_claim_value(user.active_profile)?,
        })
    }
}

struct AuthCache {
    max_entries: usize,
    access_clock: AtomicU64,
    users: RwLock<HashMap<AuthCacheKey, CachedValue<AuthUser>>>,
    request_contexts:
        RwLock<HashMap<AuthCacheKey, CachedValue<hms_db::auth::RequestContextAuthFacts>>>,
    hydration_locks: Mutex<HashMap<AuthCacheKey, Arc<tokio::sync::Mutex<()>>>>,
}

/// Only a live session probe can supply this request's policy. Never cache it
/// with the user or accept policy data from request extensions.
pub(crate) struct LiveNetworkPolicy(NetworkPolicy);

impl LiveNetworkPolicy {
    pub(crate) fn into_inner(self) -> NetworkPolicy {
        self.0
    }
}

struct AuthProbe {
    clock: AuthorizationClock,
    user: Option<AuthUser>,
    context: Option<RequestContextAuthFacts>,
    policy: Option<LiveNetworkPolicy>,
}

impl AuthProbe {
    fn cached_context(self) -> Option<(RequestContextAuthFacts, Option<LiveNetworkPolicy>)> {
        let mut facts = self
            .context
            .filter(|facts| facts.cache_is_current_at(self.clock))?;
        facts.authorization_clock = self.clock;
        refresh_security_clock(&mut facts.user, self.clock);
        Some((facts, self.policy))
    }
}

struct CachedValue<T> {
    value: T,
    expires_at: Instant,
    last_accessed_tick: AtomicU64,
}

impl AuthCache {
    fn new(max_entries: usize) -> Self {
        Self {
            max_entries,
            access_clock: AtomicU64::new(0),
            users: RwLock::new(HashMap::new()),
            request_contexts: RwLock::new(HashMap::new()),
            hydration_locks: Mutex::new(HashMap::new()),
        }
    }

    fn get_user(&self, key: &AuthCacheKey) -> Option<AuthUser> {
        cache_get(&self.users, key, self.next_access_tick())
    }

    fn put_user(&self, key: AuthCacheKey, user: AuthUser, ttl: Duration) {
        cache_put(
            &self.users,
            key,
            user,
            ttl,
            self.max_entries,
            self.next_access_tick(),
        );
    }

    fn put_user_if_absent(&self, key: AuthCacheKey, user: AuthUser, ttl: Duration) {
        if self.get_user(&key).is_none() {
            self.put_user(key, user, ttl);
        }
    }

    fn get_request_context(
        &self,
        key: &AuthCacheKey,
    ) -> Option<hms_db::auth::RequestContextAuthFacts> {
        cache_get(&self.request_contexts, key, self.next_access_tick())
    }

    // A cold waiter must check live versions *after* waiting. If another
    // request hydrated meanwhile, release the lock before the DB checkout.
    async fn cold_hydration_guard(
        &self,
        key: &AuthCacheKey,
        user_only: bool,
    ) -> Option<tokio::sync::OwnedMutexGuard<()>> {
        let warm = || {
            let now = Instant::now();
            self.request_contexts.read().is_ok_and(|contexts| {
                contexts
                    .get(key)
                    .is_some_and(|entry| entry.expires_at > now)
            }) || (user_only
                && self
                    .users
                    .read()
                    .is_ok_and(|users| users.get(key).is_some_and(|entry| entry.expires_at > now)))
        };
        if warm() {
            return None;
        }
        let guard = self.hydration_lock(key).lock_owned().await;
        (!warm()).then_some(guard)
    }

    fn put_request_context(
        &self,
        key: AuthCacheKey,
        facts: hms_db::auth::RequestContextAuthFacts,
        ttl: Duration,
    ) {
        cache_put(
            &self.request_contexts,
            key,
            facts,
            ttl,
            self.max_entries,
            self.next_access_tick(),
        );
    }

    fn next_access_tick(&self) -> u64 {
        self.access_clock.fetch_add(1, Ordering::Relaxed) + 1
    }

    fn hydration_lock(&self, key: &AuthCacheKey) -> Arc<tokio::sync::Mutex<()>> {
        let Ok(mut locks) = self.hydration_locks.lock() else {
            return Arc::new(tokio::sync::Mutex::new(()));
        };
        if let Some(lock) = locks.get(key) {
            return Arc::clone(lock);
        }
        if locks.len() >= self.max_entries {
            locks.retain(|_, lock| Arc::strong_count(lock) > 1);
        }
        if locks.len() >= self.max_entries {
            return Arc::new(tokio::sync::Mutex::new(()));
        }
        locks
            .entry(key.clone())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    fn remove_user(&self, facility_id: Uuid, user_id: Uuid) {
        if let Ok(mut users) = self.users.write() {
            users.retain(|key, _| key.facility_id != facility_id || key.user_id != user_id);
        }
        if let Ok(mut contexts) = self.request_contexts.write() {
            contexts.retain(|key, _| key.facility_id != facility_id || key.user_id != user_id);
        }
        if let Ok(mut locks) = self.hydration_locks.lock() {
            locks.retain(|key, _| key.facility_id != facility_id || key.user_id != user_id);
        }
    }

    fn remove_session(&self, facility_id: Uuid, user_id: Uuid, session_id: Uuid) {
        if let Ok(mut users) = self.users.write() {
            users.retain(|key, _| {
                key.facility_id != facility_id
                    || key.user_id != user_id
                    || key.session_id != session_id
            });
        }
        if let Ok(mut contexts) = self.request_contexts.write() {
            contexts.retain(|key, _| {
                key.facility_id != facility_id
                    || key.user_id != user_id
                    || key.session_id != session_id
            });
        }
        if let Ok(mut locks) = self.hydration_locks.lock() {
            locks.retain(|key, _| {
                key.facility_id != facility_id
                    || key.user_id != user_id
                    || key.session_id != session_id
            });
        }
    }

    fn remove_facility(&self, facility_id: Uuid) {
        if let Ok(mut users) = self.users.write() {
            users.retain(|key, _| key.facility_id != facility_id);
        }
        if let Ok(mut contexts) = self.request_contexts.write() {
            contexts.retain(|key, _| key.facility_id != facility_id);
        }
        if let Ok(mut locks) = self.hydration_locks.lock() {
            locks.retain(|key, _| key.facility_id != facility_id);
        }
    }
}

struct HotReadCache {
    // Serialize invalidation against publication only, never against DB work.
    generation: RwLock<u64>,
    omni_search: TimedLruCache<OmniSearchCacheKey, OmniSearchResult>,
    dashboard_projection:
        TimedLruCache<DashboardProjectionCacheKey, Arc<CachedDashboardProjection>>,
    patient_chronicle_startup:
        TimedLruCache<PatientChronicleStartupCacheKey, CachedChronicleStartup>,
    patient_list: TimedLruCache<PatientListCacheKey, CachedJsonBytes>,
    pharmacy_dispenses: TimedLruCache<PharmacyDispenseCacheKey, CachedJsonBytes>,
    ward_board: TimedLruCache<WardBoardCacheKey, CachedJsonBytes>,
}

impl HotReadCache {
    fn new(max_entries: usize) -> Self {
        Self {
            generation: RwLock::new(0),
            omni_search: TimedLruCache::new(max_entries),
            dashboard_projection: TimedLruCache::new(max_entries),
            patient_chronicle_startup: TimedLruCache::new(max_entries),
            patient_list: TimedLruCache::new(max_entries),
            pharmacy_dispenses: TimedLruCache::new(max_entries),
            ward_board: TimedLruCache::new(max_entries),
        }
    }

    fn publish(&self, observed: u64, put: impl FnOnce()) {
        // A mutation may have completed while a miss was being hydrated.
        if let Ok(current) = self.generation.read() {
            if *current == observed {
                put();
            }
        }
    }

    fn invalidate(&self, clear: impl FnOnce()) {
        let mut generation = self
            .generation
            .write()
            .unwrap_or_else(|err| err.into_inner());
        *generation = generation.wrapping_add(1);
        clear();
    }
}

struct TimedLruCache<K, V> {
    max_entries: usize,
    access_clock: AtomicU64,
    entries: RwLock<HashMap<K, CachedValue<V>>>,
    hydration_locks: Mutex<HashMap<K, Arc<TokioMutex<()>>>>,
}

impl<K, V> TimedLruCache<K, V>
where
    K: Clone + Eq + Hash,
    V: Clone,
{
    fn new(max_entries: usize) -> Self {
        Self {
            max_entries,
            access_clock: AtomicU64::new(0),
            entries: RwLock::new(HashMap::new()),
            hydration_locks: Mutex::new(HashMap::new()),
        }
    }

    fn get(&self, key: &K) -> Option<V> {
        cache_get(&self.entries, key, self.next_access_tick())
    }

    fn put(&self, key: K, value: V, ttl: Duration) {
        cache_put(
            &self.entries,
            key,
            value,
            ttl,
            self.max_entries,
            self.next_access_tick(),
        );
    }

    fn hydration_lock(&self, key: &K) -> Arc<TokioMutex<()>> {
        let Ok(mut locks) = self.hydration_locks.lock() else {
            return Arc::new(TokioMutex::new(()));
        };
        if locks.len() >= self.max_entries.saturating_mul(2) {
            let now = Instant::now();
            if let Ok(entries) = self.entries.read() {
                locks.retain(|key, lock| {
                    Arc::strong_count(lock) > 1
                        || entries
                            .get(key)
                            .is_some_and(|cached| cached.expires_at > now)
                });
            }
        }
        locks
            .entry(key.clone())
            .or_insert_with(|| Arc::new(TokioMutex::new(())))
            .clone()
    }

    fn clear(&self) {
        if let Ok(mut entries) = self.entries.write() {
            entries.clear();
        }
        if let Ok(mut locks) = self.hydration_locks.lock() {
            locks.clear();
        }
    }

    fn next_access_tick(&self) -> u64 {
        self.access_clock.fetch_add(1, Ordering::Relaxed) + 1
    }
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct OmniSearchCacheKey {
    facility_id: Uuid,
    user_id: Option<Uuid>,
    active_profile: DeploymentProfile,
    query_fingerprint: [u8; 32],
    query_present: bool,
    resource_types: Vec<String>,
    permission_codes: Vec<String>,
    feature_keys: Vec<String>,
    patient_visibility: Vec<String>,
    limit_per_group: i64,
}

impl OmniSearchCacheKey {
    fn new(
        facility_id: Uuid,
        ctx: &hms_access::RequestContext,
        query: &Option<String>,
        types: &[SearchResourceType],
        limit_per_group: i64,
    ) -> Self {
        let query_present = query.is_some();
        Self {
            facility_id,
            user_id: (!query_present).then_some(ctx.user_id),
            active_profile: ctx.active_profile,
            query_fingerprint: search_query_fingerprint(query),
            query_present,
            resource_types: enum_scope_key(types),
            permission_codes: enum_scope_key(&ctx.permissions),
            feature_keys: enum_scope_key(&ctx.enabled_features),
            patient_visibility: enum_scope_key(&ctx.patient_visibility),
            limit_per_group,
        }
    }
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct DashboardProjectionCacheKey {
    facility_id: Uuid,
    user_id: Uuid,
    session_version: i64,
    permission_version: i64,
    active_profile: DeploymentProfile,
    permission_codes: Vec<String>,
    feature_keys: Vec<String>,
}

impl DashboardProjectionCacheKey {
    fn from_context(facility_id: Uuid, ctx: &hms_access::RequestContext) -> Self {
        Self {
            facility_id,
            user_id: ctx.user_id,
            session_version: ctx.session_version,
            permission_version: ctx.permission_version,
            active_profile: ctx.active_profile,
            permission_codes: enum_scope_key(&ctx.permissions),
            feature_keys: enum_scope_key(&ctx.enabled_features),
        }
    }
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct DashboardRefreshGateKey {
    facility_id: Uuid,
    active_profile: DeploymentProfile,
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct PatientChronicleStartupCacheKey {
    facility_id: Uuid,
    user_id: Uuid,
    session_version: i64,
    permission_version: i64,
    active_profile: DeploymentProfile,
    permission_codes: Vec<String>,
    feature_keys: Vec<String>,
    patient_visibility: Vec<String>,
    active_authorities: Vec<String>,
    offsite: String,
    patient_id: Uuid,
    page_size: u8,
}

impl PatientChronicleStartupCacheKey {
    fn new(
        facility_id: Uuid,
        ctx: &hms_access::RequestContext,
        patient_id: Uuid,
        page_size: u8,
    ) -> Self {
        Self {
            facility_id,
            user_id: ctx.user_id,
            session_version: ctx.session_version,
            permission_version: ctx.permission_version,
            active_profile: ctx.active_profile,
            permission_codes: enum_scope_key(&ctx.permissions),
            feature_keys: enum_scope_key(&ctx.enabled_features),
            patient_visibility: enum_scope_key(&ctx.patient_visibility),
            active_authorities: enum_scope_key(&ctx.active_authorities),
            offsite: format!("{:?}", ctx.offsite),
            patient_id,
            page_size,
        }
    }
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct PatientListCacheKey {
    facility_id: Uuid,
    active_profile: DeploymentProfile,
    search_fingerprint: [u8; 32],
    search_present: bool,
    status: Option<String>,
    ordering: String,
    page_size: u8,
}

impl PatientListCacheKey {
    fn new(
        facility_id: Uuid,
        ctx: &hms_access::RequestContext,
        search: Option<&str>,
        status: &Option<PatientAdministrativeStatus>,
        ordering: &str,
        page_size: u8,
    ) -> Self {
        let (search_fingerprint, search_present) = text_filter_fingerprint(search);
        Self {
            facility_id,
            active_profile: ctx.active_profile,
            search_fingerprint,
            search_present,
            status: status.as_ref().map(|value| format!("{value:?}")),
            ordering: ordering.to_owned(),
            page_size,
        }
    }
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct PharmacyDispenseCacheKey {
    facility_id: Uuid,
    user_id: Uuid,
    session_version: i64,
    permission_version: i64,
    active_profile: DeploymentProfile,
    permission_codes: Vec<String>,
    feature_keys: Vec<String>,
    patient_visibility: Vec<String>,
    active_authorities: Vec<String>,
    page_size: u8,
}

impl PharmacyDispenseCacheKey {
    fn new(facility_id: Uuid, ctx: &hms_access::RequestContext, page_size: u8) -> Self {
        Self {
            facility_id,
            user_id: ctx.user_id,
            session_version: ctx.session_version,
            permission_version: ctx.permission_version,
            active_profile: ctx.active_profile,
            permission_codes: enum_scope_key(&ctx.permissions),
            feature_keys: enum_scope_key(&ctx.enabled_features),
            patient_visibility: enum_scope_key(&ctx.patient_visibility),
            active_authorities: enum_scope_key(&ctx.active_authorities),
            page_size,
        }
    }
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct WardBoardCacheKey {
    utc_day: chrono::NaiveDate,
    facility_id: Uuid,
    user_id: Uuid,
    session_version: i64,
    permission_version: i64,
    active_profile: DeploymentProfile,
    permission_codes: Vec<String>,
    ward_id: Option<Uuid>,
    page_size: u8,
}

impl WardBoardCacheKey {
    fn new(
        facility_id: Uuid,
        ctx: &hms_access::RequestContext,
        ward_id: Option<Uuid>,
        page_size: u8,
    ) -> Self {
        Self {
            utc_day: ward_board_cache_day(Utc::now()),
            facility_id,
            user_id: ctx.user_id,
            session_version: ctx.session_version,
            permission_version: ctx.permission_version,
            active_profile: ctx.active_profile,
            permission_codes: enum_scope_key(&ctx.permissions),
            ward_id,
            page_size,
        }
    }
}

#[derive(Default)]
struct DashboardRefreshGate {
    next_allowed_at: Mutex<HashMap<DashboardRefreshGateKey, Instant>>,
}

impl DashboardRefreshGate {
    fn claim(&self, key: DashboardRefreshGateKey, throttle: Duration) -> bool {
        let Ok(mut next_allowed_by_key) = self.next_allowed_at.lock() else {
            return true;
        };
        let now = Instant::now();
        next_allowed_by_key.retain(|_, next_allowed_at| *next_allowed_at > now);
        if next_allowed_by_key
            .get(&key)
            .is_some_and(|next_allowed_at| *next_allowed_at > now)
        {
            return false;
        }
        next_allowed_by_key.insert(key, now + throttle);
        true
    }
}

fn enum_scope_key<T: Debug>(values: &[T]) -> Vec<String> {
    let mut labels = values
        .iter()
        .map(|value| format!("{value:?}"))
        .collect::<Vec<_>>();
    labels.sort();
    labels
}

fn search_query_fingerprint(query: &Option<String>) -> [u8; 32] {
    let mut hasher = Sha256::new();
    match query {
        Some(query) => {
            hasher.update([1]);
            hasher.update(query.as_bytes());
        }
        None => hasher.update([0]),
    }
    hasher.finalize().into()
}

fn text_filter_fingerprint(value: Option<&str>) -> ([u8; 32], bool) {
    let mut hasher = Sha256::new();
    let normalized = value.map(str::trim).filter(|value| !value.is_empty());
    match normalized {
        Some(value) => {
            hasher.update([1]);
            hasher.update(value.to_lowercase().as_bytes());
            (hasher.finalize().into(), true)
        }
        None => {
            hasher.update([0]);
            (hasher.finalize().into(), false)
        }
    }
}

fn cache_get<K, T>(
    cache: &RwLock<HashMap<K, CachedValue<T>>>,
    key: &K,
    access_tick: u64,
) -> Option<T>
where
    K: Clone + Eq + Hash,
    T: Clone,
{
    let now = Instant::now();
    {
        let cache = cache.read().ok()?;
        let cached = cache.get(key)?;
        if cached.expires_at > now {
            cached
                .last_accessed_tick
                .store(access_tick, Ordering::Relaxed);
            return Some(cached.value.clone());
        }
    }

    let mut cache = cache.write().ok()?;
    if cache
        .get(key)
        .is_some_and(|cached| cached.expires_at <= now)
    {
        cache.remove(key);
    }
    None
}

fn cache_put<K, T>(
    cache: &RwLock<HashMap<K, CachedValue<T>>>,
    key: K,
    value: T,
    ttl: Duration,
    max_entries: usize,
    access_tick: u64,
) where
    K: Clone + Eq + Hash,
{
    let Ok(mut cache) = cache.write() else {
        return;
    };
    let now = Instant::now();
    if cache.len() >= max_entries {
        cache.retain(|_, cached| cached.expires_at > now);
        while cache.len() >= max_entries {
            let Some(evict_key) = cache
                .iter()
                .min_by_key(|(_, cached)| {
                    (
                        cached.last_accessed_tick.load(Ordering::Relaxed),
                        cached.expires_at,
                    )
                })
                .map(|(key, _)| key.clone())
            else {
                break;
            };
            cache.remove(&evict_key);
        }
    }
    cache.insert(
        key,
        CachedValue {
            value,
            expires_at: now + ttl,
            last_accessed_tick: AtomicU64::new(access_tick),
        },
    );
}

pub(crate) struct SessionMaterial {
    pub session: NewRefreshSession,
    pub refresh_token: String,
    pub csrf_token: String,
}

#[derive(Clone, Debug)]
pub struct LoginOutcome {
    pub ordinary_confirmation: Option<hms_domain::auth_assurance::OrdinaryConfirmationWitness>,
    pub access_token: String,
    pub refresh_token: String,
    pub csrf_token: String,
    pub session_id: Uuid,
    pub refresh_expires_at: DateTime<Utc>,
    pub session_idle_expires_at: DateTime<Utc>,
    pub session_absolute_expires_at: DateTime<Utc>,
    pub access_token_expires_in_seconds: u64,
    pub user: AuthUser,
}

#[derive(Clone, Copy, Debug)]
struct SessionDeadlines {
    session_started_at: DateTime<Utc>,
    idle_expires_at: DateTime<Utc>,
    absolute_expires_at: DateTime<Utc>,
    refresh_expires_at: DateTime<Utc>,
}

#[derive(Clone, Debug)]
pub struct PasswordResetRequestOutcome {
    pub accepted: bool,
    pub debug_token: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AccountSetupDeliveryPurpose {
    StaffAccountSetup,
    StaffPasswordReset,
}

impl AccountSetupDeliveryPurpose {
    fn as_str(self) -> &'static str {
        match self {
            Self::StaffAccountSetup => "staff_account_setup",
            Self::StaffPasswordReset => "staff_password_reset",
        }
    }
}

pub struct StaffAccountSetupDelivery {
    pub purpose: AccountSetupDeliveryPurpose,
    pub staff_id: Uuid,
    pub user_id: Uuid,
    pub email: String,
    pub display_name: String,
    pub token: String,
    pub expires_at: DateTime<Utc>,
}

#[derive(Clone)]
pub struct AccountSetupDeliveryRecord {
    pub purpose: AccountSetupDeliveryPurpose,
    pub staff_id: Uuid,
    pub user_id: Uuid,
    pub email: String,
    pub display_name: String,
    pub setup_url: String,
    pub token: String,
    pub expires_at: DateTime<Utc>,
}

// The sink exists only for configured tests; production retains no raw link.
#[derive(Clone)]
pub struct PasswordResetDeliveryRecord {
    pub user_id: Uuid,
    pub setup_url: String,
    pub token: String,
    pub expires_at: DateTime<Utc>,
}

#[derive(Serialize)]
struct PasswordResetWebhookPayload {
    purpose: &'static str,
    facility_code: String,
    user_id: Uuid,
    email: String,
    display_name: String,
    setup_url: String,
    expires_at: DateTime<Utc>,
}

#[derive(Serialize)]
struct AccountSetupWebhookPayload<'a> {
    purpose: &'static str,
    facility_code: &'a str,
    staff_id: Uuid,
    user_id: Uuid,
    email: &'a str,
    display_name: &'a str,
    setup_url: &'a str,
    expires_at: DateTime<Utc>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChangePasswordOutcome {
    Changed,
    UserNotFound,
    InvalidCurrentPassword,
    WeakPassword,
    PasswordReused,
}

#[derive(Clone, Debug)]
pub struct DependencyReadiness {
    pub name: String,
    pub ready: bool,
}

#[derive(Clone, Debug)]
pub struct ReadinessSnapshot {
    pub ready: bool,
    pub dependencies: Vec<DependencyReadiness>,
}

struct ReadinessProbe {
    deadline: tokio::time::Instant,
    snapshot: OnceCell<ReadinessSnapshot>,
}

impl AppState {
    pub async fn new(config: Config) -> Result<Self> {
        // Validate explicit migration configuration before opening any DB pool.
        let migration_endpoint = config.migration_endpoint()?;
        let started_at = Utc::now();
        let auth_cache_max_entries = config.auth_cache_max_entries;
        let password_work_max_concurrency = config.password_work_max_concurrency;
        config.admission.validate()?;
        let admission = Arc::new(Admission::new(
            config.admission,
            auth_pool_max_connections(config.database_max_connections),
        ));
        let (main_min, auth_min) = application_pool_min_connections(&config.environment);
        let transaction_pooling = config.database_pool_mode == DatabasePoolMode::Transaction;
        let pool = hms_db::pool::connect_with_statement_timeout(
            &config.database_url,
            config.database_max_connections,
            main_min,
            config.database_statement_timeout_ms,
            transaction_pooling.then_some(TimeoutPoolAlias::Clinical),
        )
        .await
        .map_err(|_| anyhow::anyhow!("Clinical database pool is unavailable."))?;
        let background_pool = hms_db::pool::connect_with_statement_timeout(
            &config.database_url,
            config.background_database_max_connections,
            0,
            config.background_database_statement_timeout_ms,
            transaction_pooling.then_some(TimeoutPoolAlias::Background),
        )
        .await
        .map_err(|_| anyhow::anyhow!("Background database pool is unavailable."))?;
        let auth_pool = hms_db::pool::connect_with_statement_timeout(
            &config.database_url,
            auth_pool_max_connections(config.database_max_connections),
            auth_min,
            config.database_statement_timeout_ms,
            transaction_pooling.then_some(TimeoutPoolAlias::Auth),
        )
        .await
        .map_err(|_| anyhow::anyhow!("Authentication database pool is unavailable."))?;

        // Keep startup maintenance on the original application route, free
        // of request deadlines. Verify every proxy alias against this route
        // before any migration, provisioning, or authenticated read.
        let startup_pool = hms_db::pool::connect_with_max_connections(&config.database_url, 1)
            .await
            .map_err(|_| anyhow::anyhow!("Startup database connection is unavailable."))?;
        if transaction_pooling {
            for runtime_pool in [&pool, &auth_pool, &background_pool] {
                hms_db::pool::require_same_database(&startup_pool, runtime_pool).await?;
            }
        }

        if let Some(endpoint) = migration_endpoint {
            // Never run migration ownership on the application PgBouncer pool.
            // The explicit route must retain a direct server session; its type
            // and hostname alone are not evidence of that deployment property.
            let migration_pool = hms_db::pool::connect_with_max_connections(endpoint, 1)
                .await
                .map_err(|_| anyhow::anyhow!("Dedicated migration connection is unavailable."))?;
            let migrated = hms_db::migrate::run(&migration_pool).await;
            timeout(Duration::from_secs(8), migration_pool.close())
                .await
                .map_err(|_| {
                    anyhow::anyhow!(
                        "Dedicated migration connection cleanup could not be confirmed."
                    )
                })?;
            migrated.context("failed to run database migrations")?;
        }

        hms_db::schema_compatibility::require_runtime_schema(&startup_pool)
            .await
            .context("required runtime schema is unavailable")?;

        if config.provision_baseline {
            hms_db::provision::provision_baseline(
                &startup_pool,
                &BaselineProvisioning::hms_local_with_facility_code(
                    config.deployment_profile,
                    config.facility_code.clone(),
                ),
            )
            .await
            .context("failed to provision baseline HMS data")?;
        }

        let facility_id =
            hms_db::facilities::facility_id_by_code(&startup_pool, &config.facility_code)
                .await?
                .context("configured facility is not provisioned")?;

        if config.search_index_rebuild_on_start {
            hms_db::search::rebuild_search_index_for_facility(&startup_pool, facility_id)
                .await
                .context("failed to rebuild OmniSearch index")?;
        }

        timeout(Duration::from_secs(8), close_pool(&startup_pool))
            .await
            .context("startup database connection cleanup could not be confirmed")?;
        warm_hot_read_query_shapes(&pool, &background_pool, facility_id).await;

        let cloudflare_access = if config.ops_auth_mode.allows_cloudflare_access() {
            Some(CloudflareAccessVerifier::new(
                config.cloudflare_access.clone(),
            )?)
        } else {
            None
        };

        Ok(Self {
            inner: Arc::new(AppStateInner {
                config,
                started_at,
                facility_id,
                pool,
                auth_pool,
                background_pool,
                readiness_probe: Mutex::default(),
                realtime_hub: Arc::new(Hub::default()),
                auth_cache: AuthCache::new(auth_cache_max_entries),
                hot_read_cache: HotReadCache::new(HOT_READ_CACHE_MAX_ENTRIES),
                password_work_limiter: Arc::new(Semaphore::new(password_work_max_concurrency)),
                admission,
                dashboard_refresh_gate: DashboardRefreshGate::default(),
                cloudflare_access,
                account_setup_deliveries: Mutex::new(Vec::new()),
                password_reset_deliveries: Mutex::new(Vec::new()),
                password_reset_delivery_limiter: Arc::new(Semaphore::new(
                    PASSWORD_RESET_DELIVERY_MAX_CONCURRENCY,
                )),
            }),
        })
    }

    pub fn started_at(&self) -> DateTime<Utc> {
        self.inner.started_at
    }

    pub fn postgres_pool_size(&self) -> u32 {
        self.inner.pool.size()
    }

    pub fn postgres_pool_idle(&self) -> usize {
        self.inner.pool.num_idle()
    }

    pub fn postgres_pool_max_connections(&self) -> u32 {
        self.inner.config.database_max_connections
    }

    pub fn auth_postgres_pool_size(&self) -> u32 {
        self.inner.auth_pool.size()
    }

    pub fn auth_postgres_pool_idle(&self) -> usize {
        self.inner.auth_pool.num_idle()
    }

    pub fn auth_postgres_pool_max_connections(&self) -> u32 {
        auth_pool_max_connections(self.inner.config.database_max_connections)
    }

    pub fn background_postgres_pool_size(&self) -> u32 {
        self.inner.background_pool.size()
    }

    pub fn background_postgres_pool_idle(&self) -> usize {
        self.inner.background_pool.num_idle()
    }

    pub fn background_postgres_pool_max_connections(&self) -> u32 {
        self.inner.config.background_database_max_connections
    }

    pub(crate) fn database_statement_timeout(&self) -> Duration {
        Duration::from_millis(u64::from(self.inner.config.database_statement_timeout_ms))
    }

    pub(crate) fn background_database_statement_timeout(&self) -> Duration {
        Duration::from_millis(u64::from(
            self.inner.config.background_database_statement_timeout_ms,
        ))
    }

    /// Stop all runtime checkouts, including those through cloned state.
    pub async fn close_pools(&self) {
        tokio::join!(
            close_pool(&self.inner.pool),
            close_pool(&self.inner.auth_pool),
            close_pool(&self.inner.background_pool),
        );
    }

    pub(crate) fn admission(&self) -> Arc<Admission> {
        Arc::clone(&self.inner.admission)
    }

    pub fn rum_enabled(&self) -> bool {
        self.inner.config.rum_enabled
    }

    pub fn ops_auth_mode(&self) -> OpsAuthMode {
        self.inner.config.ops_auth_mode
    }

    pub(crate) fn network_policy_is_optional(&self) -> bool {
        matches!(
            self.inner.config.environment.as_str(),
            "development" | "test" | "staging"
        )
    }

    pub(crate) fn trusted_proxy_cidrs(&self) -> &hms_domain::network::NetworkRanges {
        &self.inner.config.trusted_proxy_cidrs
    }

    pub fn ops_prometheus_config(&self) -> &OpsPrometheusConfig {
        &self.inner.config.ops_prometheus
    }

    pub async fn verify_cloudflare_access_operator(
        &self,
        token: &str,
    ) -> Result<CloudflareAccessIdentity, CloudflareAccessError> {
        let verifier = self
            .inner
            .cloudflare_access
            .as_ref()
            .ok_or(CloudflareAccessError::Misconfigured)?;
        verifier.verify(token).await
    }

    pub async fn readiness_snapshot(&self) -> ReadinessSnapshot {
        let probe = self.readiness_probe();
        probe
            .snapshot
            .get_or_init(|| self.check_dependencies(probe.deadline))
            .await
            .clone()
    }

    // Health, metrics and Ops share only an in-flight probe. The last caller
    // dropping its future cancels the check. A surviving caller that takes
    // over initialization inherits the original deadline.
    fn readiness_probe(&self) -> Arc<ReadinessProbe> {
        let mut current = self
            .inner
            .readiness_probe
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(probe) = current
            .upgrade()
            .filter(|probe| !probe.snapshot.initialized())
        {
            return probe;
        }
        let probe = Arc::new(ReadinessProbe {
            deadline: tokio::time::Instant::now() + READINESS_TIMEOUT,
            snapshot: OnceCell::new(),
        });
        *current = Arc::downgrade(&probe);
        probe
    }

    async fn check_dependencies(&self, deadline: tokio::time::Instant) -> ReadinessSnapshot {
        let (clinical, auth, redis) = tokio::join!(
            postgres_ready(self.db_pool(), deadline),
            postgres_ready(self.auth_pool(), deadline),
            redis_ready(self.inner.config.redis_addr.as_deref(), deadline),
        );
        let mut dependencies = vec![DependencyReadiness {
            name: "postgres".to_owned(),
            ready: clinical && auth,
        }];

        if let Some(ready) = redis {
            dependencies.push(DependencyReadiness {
                name: "redis".to_owned(),
                ready,
            });
        }

        let ready = dependencies.iter().all(|dependency| dependency.ready);
        record_readiness_metrics(ready, &dependencies);
        ReadinessSnapshot {
            ready,
            dependencies,
        }
    }

    pub(crate) fn db_pool(&self) -> &hms_db::PgPool {
        &self.inner.pool
    }

    pub(crate) fn auth_pool(&self) -> &hms_db::PgPool {
        &self.inner.auth_pool
    }

    pub(crate) fn background_pool(&self) -> &hms_db::PgPool {
        &self.inner.background_pool
    }

    pub(crate) fn downgrade(&self) -> WeakAppState {
        WeakAppState(Arc::downgrade(&self.inner))
    }

    pub(crate) fn direct_database_url(&self) -> Option<&str> {
        self.inner.config.realtime_endpoint()
    }

    pub(crate) fn realtime_hub(&self) -> &Arc<Hub> {
        &self.inner.realtime_hub
    }

    pub fn facility_id(&self) -> Uuid {
        self.inner.facility_id
    }

    pub fn cookie_secure(&self) -> bool {
        self.inner.config.cookie_secure
    }

    pub fn invalidate_auth_cache_for_user(&self, facility_id: Uuid, user_id: Uuid) {
        self.inner.auth_cache.remove_user(facility_id, user_id);
    }

    pub fn invalidate_auth_cache_for_session(
        &self,
        facility_id: Uuid,
        user_id: Uuid,
        session_id: Uuid,
    ) {
        self.inner
            .auth_cache
            .remove_session(facility_id, user_id, session_id);
    }

    pub fn invalidate_auth_cache_for_facility(&self, facility_id: Uuid) {
        self.inner.auth_cache.remove_facility(facility_id);
    }

    pub fn ensure_account_setup_delivery_available(&self) -> Result<()> {
        match self.inner.config.account_setup_delivery.mode {
            AccountSetupDeliveryMode::Disabled => {
                anyhow::bail!("staff account setup delivery is not configured")
            }
            AccountSetupDeliveryMode::Webhook | AccountSetupDeliveryMode::TestSink => Ok(()),
        }
    }

    pub async fn deliver_staff_account_setup(
        &self,
        delivery: StaffAccountSetupDelivery,
    ) -> Result<()> {
        self.ensure_account_setup_delivery_available()?;
        let setup_url = self.account_setup_url(&delivery.token)?;
        match self.inner.config.account_setup_delivery.mode {
            AccountSetupDeliveryMode::Disabled => {
                anyhow::bail!("staff account setup delivery is not configured")
            }
            AccountSetupDeliveryMode::TestSink => {
                let mut deliveries =
                    self.inner.account_setup_deliveries.lock().map_err(|_| {
                        anyhow::anyhow!("account setup delivery sink is unavailable")
                    })?;
                deliveries.push(AccountSetupDeliveryRecord {
                    purpose: delivery.purpose,
                    staff_id: delivery.staff_id,
                    user_id: delivery.user_id,
                    email: delivery.email,
                    display_name: delivery.display_name,
                    setup_url,
                    token: delivery.token,
                    expires_at: delivery.expires_at,
                });
                Ok(())
            }
            AccountSetupDeliveryMode::Webhook => {
                let webhook_url = self
                    .inner
                    .config
                    .account_setup_delivery
                    .webhook_url
                    .as_deref()
                    .ok_or_else(|| anyhow::anyhow!("account setup webhook is not configured"))?;
                let payload = AccountSetupWebhookPayload {
                    purpose: delivery.purpose.as_str(),
                    facility_code: &self.inner.config.facility_code,
                    staff_id: delivery.staff_id,
                    user_id: delivery.user_id,
                    email: &delivery.email,
                    display_name: &delivery.display_name,
                    setup_url: &setup_url,
                    expires_at: delivery.expires_at,
                };
                let client = reqwest::Client::builder()
                    .timeout(self.inner.config.account_setup_delivery.timeout)
                    .redirect(reqwest::redirect::Policy::none())
                    .build()?;
                let response = client.post(webhook_url).json(&payload).send().await?;
                if !response.status().is_success() {
                    anyhow::bail!("account setup delivery webhook returned a non-success status");
                }
                Ok(())
            }
        }
    }

    pub fn latest_test_account_setup_delivery(
        &self,
        user_id: Uuid,
        purpose: AccountSetupDeliveryPurpose,
    ) -> Option<AccountSetupDeliveryRecord> {
        if self.inner.config.account_setup_delivery.mode != AccountSetupDeliveryMode::TestSink {
            return None;
        }
        self.inner
            .account_setup_deliveries
            .lock()
            .ok()?
            .iter()
            .rev()
            .find(|delivery| delivery.user_id == user_id && delivery.purpose == purpose)
            .cloned()
    }

    fn account_setup_url(&self, token: &str) -> Result<String> {
        let base = self
            .inner
            .config
            .account_setup_delivery
            .public_app_url
            .as_deref()
            .unwrap_or("http://localhost");
        let mut url = reqwest::Url::parse(base)?;
        url.set_path("/reset-password/confirm");
        // Form-encode before moving to the fragment. The initial document
        // request and reverse-proxy access logs must never receive the secret.
        url.query_pairs_mut().clear().append_pair("token", token);
        let fragment = url.query().map(str::to_owned);
        url.set_query(None);
        url.set_fragment(fragment.as_deref());
        Ok(url.to_string())
    }

    pub fn latest_test_password_reset_delivery(
        &self,
        user_id: Uuid,
    ) -> Option<PasswordResetDeliveryRecord> {
        if self.inner.config.account_setup_delivery.mode != AccountSetupDeliveryMode::TestSink {
            return None;
        }
        self.inner
            .password_reset_deliveries
            .lock()
            .ok()?
            .iter()
            .rev()
            .find(|delivery| delivery.user_id == user_id)
            .cloned()
    }

    fn dispatch_password_reset_link(
        &self,
        user: hms_db::auth::UserAccount,
        token: String,
        expires_at: DateTime<Utc>,
        delivery_permit: tokio::sync::OwnedSemaphorePermit,
    ) -> Result<()> {
        let setup_url = self.account_setup_url(&token)?;
        match self.inner.config.account_setup_delivery.mode {
            AccountSetupDeliveryMode::Disabled => Ok(()),
            AccountSetupDeliveryMode::TestSink => {
                self.inner
                    .password_reset_deliveries
                    .lock()
                    .map_err(|_| anyhow::anyhow!("password reset delivery sink unavailable"))?
                    .push(PasswordResetDeliveryRecord {
                        user_id: user.id,
                        setup_url,
                        token,
                        expires_at,
                    });
                Ok(())
            }
            AccountSetupDeliveryMode::Webhook => {
                let webhook_url = self
                    .inner
                    .config
                    .account_setup_delivery
                    .webhook_url
                    .clone()
                    .ok_or_else(|| anyhow::anyhow!("password reset delivery is not configured"))?;
                let client = reqwest::Client::builder()
                    .timeout(self.inner.config.account_setup_delivery.timeout)
                    .redirect(reqwest::redirect::Policy::none())
                    .build()?;
                let payload = PasswordResetWebhookPayload {
                    purpose: "password_reset",
                    facility_code: self.inner.config.facility_code.clone(),
                    user_id: user.id,
                    email: user.email,
                    display_name: user.display_name,
                    setup_url,
                    expires_at,
                };
                // The token is only in the in-memory link sent to the trusted
                // adapter. No external I/O or delivery latency on this request.
                tokio::spawn(async move {
                    let _delivery_permit = delivery_permit;
                    match client.post(webhook_url).json(&payload).send().await {
                        Ok(response) if response.status().is_success() => {}
                        _ => tracing::warn!("password reset delivery failed"),
                    }
                });
                Ok(())
            }
        }
    }

    pub async fn omni_search(
        &self,
        ctx: &hms_access::RequestContext,
        query: Option<String>,
        types: Vec<SearchResourceType>,
        limit_per_group: i64,
    ) -> Result<OmniSearchResult> {
        hms_access::require_facility(ctx, self.inner.facility_id)
            .map_err(|_| anyhow::anyhow!("search facility scope is unavailable"))?;
        let query = hms_domain::search::effective_omni_query(query.as_deref());
        let cache_key =
            OmniSearchCacheKey::new(self.inner.facility_id, ctx, &query, &types, limit_per_group);
        if let Some(result) = self.inner.hot_read_cache.omni_search.get(&cache_key) {
            return Ok(result);
        }
        let cache_guard = self
            .inner
            .hot_read_cache
            .omni_search
            .hydration_lock(&cache_key)
            .lock_owned()
            .await;
        if let Some(result) = self.inner.hot_read_cache.omni_search.get(&cache_key) {
            return Ok(result);
        }

        let generation = self.hot_read_generation();
        let result = hms_db::search::omni_search(
            self.background_pool(),
            OmniSearchFilters {
                facility_id: self.inner.facility_id,
                user_id: ctx.user_id,
                query,
                types,
                limit_per_group,
                permission_codes: ctx.permissions.clone(),
                feature_keys: ctx.enabled_features.clone(),
                patient_visibility: ctx.patient_visibility.clone(),
            },
        )
        .await?;
        let cache = &self.inner.hot_read_cache;
        cache.publish(generation, || {
            cache
                .omni_search
                .put(cache_key, result.clone(), OMNI_SEARCH_CACHE_TTL);
        });
        drop(cache_guard);
        Ok(result)
    }

    pub async fn dashboard_projection(
        &self,
        ctx: &hms_access::RequestContext,
        navigation: NavigationManifest,
    ) -> Result<DashboardProjectionRead> {
        Ok(self
            .cached_dashboard_projection(ctx, || navigation)
            .await?
            .projection
            .clone())
    }

    pub(crate) async fn cached_dashboard_projection(
        &self,
        ctx: &hms_access::RequestContext,
        navigation: impl FnOnce() -> NavigationManifest,
    ) -> Result<Arc<CachedDashboardProjection>> {
        let cache_key = DashboardProjectionCacheKey::from_context(self.inner.facility_id, ctx);
        if let Some(projection) = self
            .inner
            .hot_read_cache
            .dashboard_projection
            .get(&cache_key)
        {
            return Ok(projection);
        }

        let generation = self.hot_read_generation();
        let projection = hms_db::dashboard::read_dashboard_projection(
            self.background_pool(),
            self.inner.facility_id,
            navigation(),
        )
        .await?;
        let projection = Arc::new(CachedDashboardProjection::new(projection));
        let cache = &self.inner.hot_read_cache;
        cache.publish(generation, || {
            cache.dashboard_projection.put(
                cache_key,
                projection.clone(),
                DASHBOARD_PROJECTION_CACHE_TTL,
            )
        });
        Ok(projection)
    }

    pub(crate) fn invalidate_dashboard_projection_cache(&self) {
        let cache = &self.inner.hot_read_cache;
        cache.invalidate(|| cache.dashboard_projection.clear());
    }

    pub fn claim_dashboard_projection_refresh_enqueue(
        &self,
        ctx: &hms_access::RequestContext,
    ) -> bool {
        self.inner.dashboard_refresh_gate.claim(
            DashboardRefreshGateKey {
                facility_id: self.inner.facility_id,
                active_profile: ctx.active_profile,
            },
            DASHBOARD_REFRESH_QUEUE_THROTTLE,
        )
    }

    pub(crate) fn hot_read_generation(&self) -> u64 {
        *self
            .inner
            .hot_read_cache
            .generation
            .read()
            .unwrap_or_else(|err| err.into_inner())
    }

    pub(crate) fn cached_ward_board(
        &self,
        ctx: &hms_access::RequestContext,
        ward_id: Option<Uuid>,
        page_size: u8,
    ) -> Option<CachedJsonBytes> {
        let cache_key = WardBoardCacheKey::new(self.inner.facility_id, ctx, ward_id, page_size);
        self.inner.hot_read_cache.ward_board.get(&cache_key)
    }

    pub(crate) fn put_cached_ward_board(
        &self,
        ctx: &hms_access::RequestContext,
        ward_id: Option<Uuid>,
        page_size: u8,
        response: CachedJsonBytes,
        generation: u64,
    ) {
        let cache_key = WardBoardCacheKey::new(self.inner.facility_id, ctx, ward_id, page_size);
        let cache = &self.inner.hot_read_cache;
        cache.publish(generation, || {
            cache
                .ward_board
                .put(cache_key, response, WARD_BOARD_CACHE_TTL)
        });
    }

    pub(crate) fn invalidate_ward_board_cache(&self) {
        let cache = &self.inner.hot_read_cache;
        cache.invalidate(|| cache.ward_board.clear());
    }

    pub(crate) fn cached_patient_list(
        &self,
        ctx: &hms_access::RequestContext,
        search: Option<&str>,
        status: &Option<PatientAdministrativeStatus>,
        ordering: &str,
        page_size: u8,
    ) -> Option<CachedJsonBytes> {
        let cache_key = PatientListCacheKey::new(
            self.inner.facility_id,
            ctx,
            search,
            status,
            ordering,
            page_size,
        );
        self.inner.hot_read_cache.patient_list.get(&cache_key)
    }

    pub(crate) fn put_cached_patient_list(
        &self,
        ctx: &hms_access::RequestContext,
        search: Option<&str>,
        status: &Option<PatientAdministrativeStatus>,
        ordering: &str,
        page_size: u8,
        response: CachedJsonBytes,
        generation: u64,
    ) {
        let cache_key = PatientListCacheKey::new(
            self.inner.facility_id,
            ctx,
            search,
            status,
            ordering,
            page_size,
        );
        let cache = &self.inner.hot_read_cache;
        cache.publish(generation, || {
            cache
                .patient_list
                .put(cache_key, response, PATIENT_LIST_CACHE_TTL)
        });
    }

    pub(crate) fn patient_list_cache_lock(
        &self,
        ctx: &hms_access::RequestContext,
        search: Option<&str>,
        status: &Option<PatientAdministrativeStatus>,
        ordering: &str,
        page_size: u8,
    ) -> Arc<TokioMutex<()>> {
        let cache_key = PatientListCacheKey::new(
            self.inner.facility_id,
            ctx,
            search,
            status,
            ordering,
            page_size,
        );
        self.inner
            .hot_read_cache
            .patient_list
            .hydration_lock(&cache_key)
    }

    pub(crate) fn invalidate_patient_list_cache(&self) {
        let cache = &self.inner.hot_read_cache;
        cache.invalidate(|| cache.patient_list.clear());
    }

    pub(crate) fn invalidate_patient_registry_cache(&self) {
        let cache = &self.inner.hot_read_cache;
        cache.invalidate(|| {
            cache.patient_list.clear();
            cache.patient_chronicle_startup.clear();
            cache.omni_search.clear();
        });
    }

    pub(crate) fn cached_patient_chronicle_startup(
        &self,
        ctx: &hms_access::RequestContext,
        patient_id: Uuid,
        page_size: u8,
    ) -> Option<CachedChronicleStartup> {
        let cache_key = PatientChronicleStartupCacheKey::new(
            self.inner.facility_id,
            ctx,
            patient_id,
            page_size,
        );
        self.inner
            .hot_read_cache
            .patient_chronicle_startup
            .get(&cache_key)
    }

    pub(crate) fn put_cached_patient_chronicle_startup(
        &self,
        ctx: &hms_access::RequestContext,
        patient_id: Uuid,
        page_size: u8,
        response: CachedChronicleStartup,
        generation: u64,
    ) {
        let cache_key = PatientChronicleStartupCacheKey::new(
            self.inner.facility_id,
            ctx,
            patient_id,
            page_size,
        );
        let cache = &self.inner.hot_read_cache;
        cache.publish(generation, || {
            cache.patient_chronicle_startup.put(
                cache_key,
                response,
                PATIENT_CHRONICLE_STARTUP_CACHE_TTL,
            )
        });
    }

    pub(crate) fn patient_chronicle_startup_cache_lock(
        &self,
        ctx: &hms_access::RequestContext,
        patient_id: Uuid,
        page_size: u8,
    ) -> Arc<TokioMutex<()>> {
        let cache_key = PatientChronicleStartupCacheKey::new(
            self.inner.facility_id,
            ctx,
            patient_id,
            page_size,
        );
        self.inner
            .hot_read_cache
            .patient_chronicle_startup
            .hydration_lock(&cache_key)
    }

    pub(crate) fn invalidate_patient_chronicle_cache(&self) {
        let cache = &self.inner.hot_read_cache;
        cache.invalidate(|| cache.patient_chronicle_startup.clear());
    }

    pub(crate) fn cached_pharmacy_dispenses(
        &self,
        ctx: &hms_access::RequestContext,
        page_size: u8,
    ) -> Option<CachedJsonBytes> {
        let cache_key = PharmacyDispenseCacheKey::new(self.inner.facility_id, ctx, page_size);
        self.inner.hot_read_cache.pharmacy_dispenses.get(&cache_key)
    }

    pub(crate) fn put_cached_pharmacy_dispenses(
        &self,
        ctx: &hms_access::RequestContext,
        page_size: u8,
        response: CachedJsonBytes,
        generation: u64,
    ) {
        let cache_key = PharmacyDispenseCacheKey::new(self.inner.facility_id, ctx, page_size);
        let cache = &self.inner.hot_read_cache;
        cache.publish(generation, || {
            cache
                .pharmacy_dispenses
                .put(cache_key, response, PHARMACY_DISPENSE_CACHE_TTL)
        });
    }

    pub(crate) fn pharmacy_dispenses_cache_lock(
        &self,
        ctx: &hms_access::RequestContext,
        page_size: u8,
    ) -> Arc<TokioMutex<()>> {
        let cache_key = PharmacyDispenseCacheKey::new(self.inner.facility_id, ctx, page_size);
        self.inner
            .hot_read_cache
            .pharmacy_dispenses
            .hydration_lock(&cache_key)
    }

    pub(crate) fn invalidate_pharmacy_dispense_cache(&self) {
        let cache = &self.inner.hot_read_cache;
        cache.invalidate(|| cache.pharmacy_dispenses.clear());
    }

    pub fn verify_access_token(
        &self,
        token: &str,
    ) -> Result<AccessClaims, jsonwebtoken::errors::Error> {
        verify_access_token(&self.inner.config.jwt_secret, token)
    }

    pub async fn auth_user(&self, user_id: Uuid) -> Result<Option<AuthUser>> {
        Ok(hms_db::auth::user_by_id(&self.inner.auth_pool, user_id)
            .await?
            .map(|user| user.to_auth_user()))
    }

    pub async fn auth_user_for_facility(
        &self,
        user_id: Uuid,
        facility_id: Uuid,
    ) -> Result<Option<AuthUser>> {
        Ok(
            hms_db::auth::user_by_id_for_facility(&self.inner.auth_pool, user_id, facility_id)
                .await?
                .map(|user| user.to_auth_user()),
        )
    }

    pub async fn auth_user_for_claims(&self, claims: &AccessClaims) -> Result<Option<AuthUser>> {
        if claims.facility_id != self.facility_id() {
            return Ok(None);
        }

        let cache_key = AuthCacheKey::from_claims(claims);
        let cache = &self.inner.auth_cache;
        let cold_guard = cache.cold_hydration_guard(&cache_key, true).await;
        let Some(probe) = self.current_auth_probe(claims, false).await? else {
            self.invalidate_auth_cache_for_user(claims.facility_id, claims.sub);
            return Ok(None);
        };

        let current_clock = probe.clock;
        if let Some(user) = self.cached_auth_user_for_claims(&cache_key, claims, probe) {
            return Ok(Some(user));
        }

        let _hydration_guard = match cold_guard {
            Some(guard) => guard,
            None => cache.hydration_lock(&cache_key).lock_owned().await,
        };

        let facts = self
            .request_context_facts(claims.sub, self.facility_id(), claims.session_id)
            .await?;
        let mut user = facts.as_ref().map(|facts| facts.user.clone());
        if let Some(user) = user.as_mut() {
            install_response_clock(
                user,
                facts
                    .as_ref()
                    .map(|facts| facts.authorization_clock)
                    .unwrap_or(current_clock),
                claims,
            )?;
        }
        if let Some(facts) = facts {
            if auth_user_matches_claims(&facts.user, claims) {
                if let Some(ttl) =
                    self.auth_cache_ttl_until(facts.cache_expires_at, facts.authorization_clock)
                {
                    self.inner
                        .auth_cache
                        .put_user(cache_key.clone(), facts.user.clone(), ttl);
                    self.inner
                        .auth_cache
                        .put_request_context(cache_key, facts, ttl);
                }
            }
        }

        Ok(user)
    }

    async fn auth_versions_for_claims(
        &self,
        claims: &AccessClaims,
        include_policy: bool,
    ) -> Result<Option<(UserAuthVersions, Option<LiveNetworkPolicy>)>> {
        if include_policy {
            match hms_db::auth::session_auth_versions_and_policy_for_facility(
                &self.inner.auth_pool,
                claims.sub,
                claims.facility_id,
                claims.session_id,
            )
            .await
            {
                Ok(result) => {
                    return Ok(result
                        .map(|(versions, policy)| (versions, Some(LiveNetworkPolicy(policy)))));
                }
                // Recover the original auth-before-policy error ordering for a
                // broken schema or decoder. Never retry a timeout or pool outage.
                Err(error) if can_separate_policy_read(&error) => {}
                Err(error) => return Err(error),
            }
        }
        Ok(hms_db::auth::session_auth_versions_for_facility(
            &self.inner.auth_pool,
            claims.sub,
            claims.facility_id,
            claims.session_id,
        )
        .await?
        .map(|versions| (versions, None)))
    }

    async fn current_auth_probe(
        &self,
        claims: &AccessClaims,
        include_policy: bool,
    ) -> Result<Option<AuthProbe>> {
        let Some((versions, policy)) = self
            .auth_versions_for_claims(claims, include_policy)
            .await?
        else {
            return Ok(None);
        };
        let key = AuthCacheKey::from_claims(claims);
        // Validate the exact clone we return, even if another request replaces
        // the cache entry while this one checks its security versions.
        let mut context = self.inner.auth_cache.get_request_context(&key);
        let mut user = self.inner.auth_cache.get_user(&key);
        // A backwards DB observation invalidates timed authority projections;
        // it is not a cache key or security-version equality component.
        if context.as_ref().is_some_and(|facts| {
            versions.authorization_clock.observed_at() < facts.authorization_clock.observed_at()
                || facts.user.auth_security.factor_version != versions.auth_factor_version
                || facts.user.auth_security.assurance_version != versions.assurance_version
                || facts.user.password_change_required != versions.password_change_required
                || facts.feature_flags_fingerprint() != versions.feature_flags_fingerprint
        }) || user.as_ref().is_some_and(|u| {
            u.auth_security.factor_version != versions.auth_factor_version
                || u.auth_security.assurance_version != versions.assurance_version
                || u.password_change_required != versions.password_change_required
        }) {
            self.invalidate_auth_cache_for_user(claims.facility_id, claims.sub);
            context = None;
            user = None;
        }
        if versions.session_version != claims.session_version
            || versions.permission_version != claims.permission_version
            || deployment_profile_claim_value(versions.active_profile).as_deref()
                != Some(claims.active_profile.as_str())
        {
            return Ok(None);
        }
        // A shorter current session can bound this clone only. A later
        // deadline cannot renew the stored context or its cache TTL.
        let Some(expires_at) = versions.session_expires_at else {
            return Ok(None);
        };
        if versions
            .authorization_clock
            .remaining_until(expires_at)
            .is_none()
        {
            return Ok(None);
        }
        if let Some(facts) = &mut context {
            facts.session_expires_at = facts.session_expires_at.min(expires_at);
            facts.cache_expires_at = facts.cache_expires_at.min(expires_at);
        }
        Ok(Some(AuthProbe {
            clock: versions.authorization_clock,
            user,
            context,
            policy,
        }))
    }

    fn cached_auth_user_for_claims(
        &self,
        cache_key: &AuthCacheKey,
        claims: &AccessClaims,
        probe: AuthProbe,
    ) -> Option<AuthUser> {
        let clock = probe.clock;
        if let Some(mut user) = probe.user {
            refresh_security_clock(&mut user, clock);
            if install_response_clock(&mut user, clock, claims).is_err() {
                return None;
            }
            return Some(user);
        }
        let mut facts = probe.context?;
        refresh_security_clock(&mut facts.user, clock);
        if install_response_clock(&mut facts.user, clock, claims).is_err() {
            return None;
        }
        if !auth_user_matches_claims(&facts.user, claims) {
            return None;
        }
        let ttl = self.auth_cache_ttl_until(facts.cache_expires_at, facts.authorization_clock)?;
        self.inner
            .auth_cache
            .put_user_if_absent(cache_key.clone(), facts.user.clone(), ttl);
        Some(facts.user)
    }

    pub async fn request_context_facts(
        &self,
        user_id: Uuid,
        facility_id: Uuid,
        session_id: Uuid,
    ) -> Result<Option<hms_db::auth::RequestContextAuthFacts>> {
        hms_db::auth::request_context_facts(
            &self.inner.auth_pool,
            user_id,
            facility_id,
            session_id,
            self.inner.config.deployment_profile,
        )
        .await
    }

    pub async fn request_context_facts_for_claims(
        &self,
        claims: &AccessClaims,
        route_pattern: &str,
    ) -> Result<Option<hms_db::auth::RequestContextAuthFacts>> {
        Ok(self
            .request_context_for_claims(claims, route_pattern, false)
            .await?
            .map(|(facts, _)| facts))
    }

    pub(crate) async fn request_context_for_claims(
        &self,
        claims: &AccessClaims,
        route_pattern: &str,
        include_policy: bool,
    ) -> Result<Option<(RequestContextAuthFacts, Option<LiveNetworkPolicy>)>> {
        let facility_safe = self.inner.config.facility_code.as_str();
        if claims.facility_id != self.facility_id() {
            hms_observability::record_request_context_cache_miss(route_pattern, facility_safe);
            return Ok(None);
        }

        let cache_key = AuthCacheKey::from_claims(claims);
        let cache = &self.inner.auth_cache;
        let cold_guard = cache.cold_hydration_guard(&cache_key, false).await;
        let Some(probe) = self
            .current_auth_probe(claims, include_policy && cold_guard.is_none())
            .await?
        else {
            self.invalidate_auth_cache_for_user(claims.facility_id, claims.sub);
            return Ok(None);
        };

        if let Some(hit) = probe.cached_context() {
            hms_observability::record_request_context_cache_hit(route_pattern, facility_safe);
            return Ok(Some(hit));
        }

        // A warm entry can expire or be invalidated during the probe. In that
        // case acquire the lock and hydrate from live session state. Never
        // reuse an entry or policy snapshot checked before this wait.
        let _hydration_guard = match cold_guard {
            Some(guard) => guard,
            None => cache.hydration_lock(&cache_key).lock_owned().await,
        };

        hms_observability::record_request_context_cache_miss(route_pattern, facility_safe);
        let started_at = Instant::now();
        let facts = self
            .request_context_facts(claims.sub, self.facility_id(), claims.session_id)
            .await?;
        hms_observability::record_request_context_hydration_db_time(
            route_pattern,
            facility_safe,
            started_at.elapsed(),
        );
        if let Some(facts) = &facts {
            if auth_user_matches_claims(&facts.user, claims) {
                if let Some(ttl) =
                    self.auth_cache_ttl_until(facts.cache_expires_at, facts.authorization_clock)
                {
                    self.inner.auth_cache.put_request_context(
                        cache_key.clone(),
                        facts.clone(),
                        ttl,
                    );
                    self.inner
                        .auth_cache
                        .put_user_if_absent(cache_key, facts.user.clone(), ttl);
                }
            }
        }
        Ok(facts.map(|facts| (facts, None)))
    }

    pub async fn active_authorities_for_user(&self, user_id: Uuid) -> Result<Vec<ActiveAuthority>> {
        hms_db::admin::active_authorities_for_user(&self.inner.pool, self.facility_id(), user_id)
            .await
    }

    pub async fn request_context_admin_facts(
        &self,
        user_id: Uuid,
    ) -> Result<hms_db::admin::RequestContextAdminFacts> {
        hms_db::admin::request_context_admin_facts(
            &self.inner.pool,
            self.facility_id(),
            user_id,
            self.inner.config.deployment_profile,
        )
        .await
    }

    pub async fn update_auth_profile(
        &self,
        user_id: Uuid,
        facility_id: Uuid,
        payload: UpdateAuthProfileRequest,
    ) -> Result<Option<AuthUser>> {
        self.invalidate_auth_cache_for_user(facility_id, user_id);
        let user =
            hms_db::auth::update_user_profile(&self.inner.pool, facility_id, user_id, payload)
                .await?
                .map(|user| user.to_auth_user());
        Ok(user)
    }

    pub async fn login(
        &self,
        email: &str,
        password: &str,
        device: Option<&str>,
        request: Option<String>,
    ) -> Result<Option<LoginOutcome>> {
        let Some((user, password_at)) = self
            .verify_login_credentials(email, password, device, request.clone())
            .await?
        else {
            return Ok(None);
        };
        if user.auth_security.passkey_required || user.auth_security.passkey_enrolled {
            return Ok(None);
        }
        self.issue_session_for_user(&user, None, None, device, None, None, request, password_at)
            .await
    }

    pub(crate) async fn verify_login_credentials(
        &self,
        email: &str,
        password: &str,
        device_label: Option<&str>,
        request_id: Option<String>,
    ) -> Result<Option<(UserAccount, DateTime<Utc>)>> {
        let user = hms_db::auth::user_by_email_and_facility(
            &self.inner.pool,
            email.trim(),
            self.inner.facility_id,
        )
        .await?;
        let Some(user) = user else {
            let Some(reservation) = hms_db::auth::reserve_login_attempt(
                &self.inner.pool,
                self.inner.facility_id,
                "auth_login",
                None,
            )
            .await?
            else {
                return Ok(None);
            };
            if !hms_db::auth::complete_login_attempt(&self.inner.pool, reservation, true).await? {
                return Ok(None);
            }
            hms_db::auth::insert_login_failure_audit(
                &self.inner.pool,
                NewAuthAuditEvent {
                    facility_id: self.inner.facility_id,
                    actor_user_id: None,
                    request_id,
                    event_type: "auth.login.failed".to_owned(),
                    resource_type: "auth_login".to_owned(),
                    resource_id: None,
                    metadata: serde_json::json!({
                        "severity": "medium",
                        "outcome": "failed",
                        "resolution": "unresolved"
                    }),
                },
            )
            .await?;
            return Ok(None);
        };

        let Some((password_matches, _password_work_permit, password_at)) =
            self.verify_login_password_bounded(&user, password).await?
        else {
            return Ok(None);
        };

        if !password_matches {
            hms_db::auth::insert_login_failure_audit(
                &self.inner.pool,
                NewAuthAuditEvent {
                    facility_id: user.facility_id,
                    actor_user_id: None,
                    request_id,
                    event_type: "auth.login.failed".to_owned(),
                    resource_type: "auth_user".to_owned(),
                    resource_id: Some(user.id),
                    metadata: serde_json::json!({
                        "severity": "medium",
                        "outcome": "failed"
                    }),
                },
            )
            .await?;
            return Ok(None);
        }

        let _ = device_label;
        Ok(Some((user, password_at)))
    }

    pub async fn refresh(
        &self,
        refresh_token: &str,
        csrf_token: &str,
        request_id: Option<String>,
    ) -> Result<Option<LoginOutcome>> {
        let token_hash = hash_refresh_token(refresh_token);
        let csrf_token_hash = hash_refresh_token(csrf_token);
        let old_session =
            hms_db::auth::refresh_session_by_token_hash_clocked(&self.inner.pool, &token_hash)
                .await?;
        let Some((old_session, refresh_clock)) = old_session else {
            return Ok(None);
        };

        if old_session.revoked_at.is_some() {
            let _ = hms_db::auth::revoke_refresh_session_family_with_audit(
                &self.inner.pool,
                old_session.session_family_id,
                "refresh_token_reuse_detected",
                NewAuthAuditEvent {
                    facility_id: old_session.facility_id,
                    actor_user_id: None,
                    request_id,
                    event_type: "auth.refresh_token_reuse.detected".to_owned(),
                    resource_type: "auth_session_family".to_owned(),
                    resource_id: Some(old_session.session_family_id),
                    metadata: serde_json::json!({
                        "severity": "high",
                        "subject_user_id": old_session.user_id
                    }),
                },
            )
            .await?;
            self.invalidate_auth_cache_for_user(old_session.facility_id, old_session.user_id);
            warn!(
                session_family_id = %old_session.session_family_id,
                "revoked refresh-session family after refresh token reuse"
            );
            return Ok(None);
        }
        if !refresh_deadlines_current(&old_session, refresh_clock) {
            return Ok(None);
        }
        if old_session.csrf_token_hash != csrf_token_hash {
            return Ok(None);
        }

        let user = hms_db::auth::user_by_id(&self.inner.pool, old_session.user_id).await?;
        let Some(user) = user else {
            return Ok(None);
        };

        if user.facility_id != old_session.facility_id
            || user.session_version != old_session.session_version
            || user.permission_version != old_session.permission_version_at_issue
        {
            return Ok(None);
        }

        let Some(material) = self.prepare_session(
            &user,
            Some(old_session.session_family_id),
            Some(old_session.session_id),
            old_session.device_label.as_deref(),
            Some(old_session.session_started_at),
            Some(old_session.absolute_expires_at),
            Some(refresh_clock),
        )?
        else {
            return Ok(None);
        };
        if !hms_db::auth::assurance::rotate_session(
            &self.inner.pool,
            &material.session,
            &token_hash,
            &csrf_token_hash,
        )
        .await?
        {
            return Ok(None);
        }
        self.invalidate_auth_cache_for_session(
            old_session.facility_id,
            old_session.user_id,
            old_session.session_id,
        );
        self.finish_session(&user, material).await
    }

    pub async fn logout(&self, refresh_token: &str, csrf_token: &str) -> Result<()> {
        let token_hash = hash_refresh_token(refresh_token);
        let csrf_token_hash = hash_refresh_token(csrf_token);
        let session =
            hms_db::auth::refresh_session_by_token_hash(&self.inner.pool, &token_hash).await?;
        let revoked = hms_db::auth::revoke_refresh_session(
            &self.inner.pool,
            &token_hash,
            &csrf_token_hash,
            "logout",
        )
        .await?;
        if revoked {
            if let Some(session) = session {
                self.invalidate_auth_cache_for_session(
                    session.facility_id,
                    session.user_id,
                    session.session_id,
                );
            }
        }
        Ok(())
    }

    pub async fn request_password_reset(&self, email: &str) -> Result<PasswordResetRequestOutcome> {
        let Some(user) = hms_db::auth::user_by_email_and_facility(
            &self.inner.pool,
            email.trim(),
            self.inner.facility_id,
        )
        .await?
        else {
            return Ok(PasswordResetRequestOutcome {
                accepted: true,
                debug_token: None,
            });
        };

        if self.inner.config.account_setup_delivery.mode == AccountSetupDeliveryMode::Disabled {
            return Ok(PasswordResetRequestOutcome {
                accepted: true,
                debug_token: None,
            });
        }
        // Admission happens before issuing a token. Slow delivery must neither
        // accumulate detached tasks nor consume password-hashing capacity.
        let Ok(delivery_permit) = self
            .inner
            .password_reset_delivery_limiter
            .clone()
            .try_acquire_owned()
        else {
            return Ok(PasswordResetRequestOutcome {
                accepted: true,
                debug_token: None,
            });
        };
        // Public reset delivery has a separate persistent budget so an attacker
        // cannot turn this endpoint into an unbounded email or token generator.
        let Some(reservation) = hms_db::auth::reserve_login_attempt(
            &self.inner.pool,
            user.facility_id,
            "auth_password_reset",
            Some(user.id),
        )
        .await?
        else {
            return Ok(PasswordResetRequestOutcome {
                accepted: true,
                debug_token: None,
            });
        };
        if !hms_db::auth::complete_login_attempt(&self.inner.pool, reservation, true).await? {
            return Ok(PasswordResetRequestOutcome {
                accepted: true,
                debug_token: None,
            });
        }

        let raw_token = generate_secret_token();
        let expires_at = Utc::now() + chrono::Duration::minutes(30);
        hms_db::auth::record_password_reset_request(
            &self.inner.pool,
            &hms_db::auth::NewPasswordResetToken {
                token_hash: hash_refresh_token(&raw_token),
                user_id: user.id,
                facility_id: user.facility_id,
                expires_at,
            },
        )
        .await?;
        let debug_token = (self.inner.config.environment == "test").then(|| raw_token.clone());
        if self
            .dispatch_password_reset_link(user, raw_token, expires_at, delivery_permit)
            .is_err()
        {
            // Never expose account existence, recipient, raw token or adapter URL.
            tracing::warn!("password reset delivery could not be scheduled");
        }

        Ok(PasswordResetRequestOutcome {
            accepted: true,
            debug_token,
        })
    }

    pub async fn complete_password_reset(&self, token: &str, new_password: &str) -> Result<bool> {
        if !password_meets_policy(new_password) {
            return Ok(false);
        }

        let token_hash = hash_refresh_token(token);
        let Some(reset_token) =
            hms_db::auth::password_reset_token_by_hash(&self.inner.pool, &token_hash).await?
        else {
            return Ok(false);
        };

        if reset_token.used_at.is_some()
            || reset_token.expires_at <= Utc::now()
            || reset_token.facility_id != self.facility_id()
        {
            return Ok(false);
        }

        let previous_hashes =
            hms_db::auth::password_hashes_for_user(&self.inner.pool, reset_token.user_id, 5)
                .await?;
        for hash in &previous_hashes {
            if self.verify_password_bounded(hash, new_password).await? {
                return Ok(false);
            }
        }

        let new_password_hash = self.hash_password_bounded(new_password).await?;
        self.invalidate_auth_cache_for_user(reset_token.facility_id, reset_token.user_id);
        let completed = hms_db::auth::complete_password_reset(
            &self.inner.pool,
            &token_hash,
            reset_token.user_id,
            previous_hashes
                .first()
                .ok_or_else(|| anyhow::anyhow!("password reset account unavailable"))?,
            &new_password_hash,
        )
        .await?;

        if completed {
            self.invalidate_auth_cache_for_user(reset_token.facility_id, reset_token.user_id);
            hms_db::events::insert_domain_event(
                &self.inner.pool,
                &hms_db::events::NewDomainEvent {
                    id: Uuid::new_v4(),
                    kind: DomainEventKind::PasswordResetCompleted,
                    aggregate_type: "user".to_owned(),
                    aggregate_id: Some(reset_token.user_id),
                    facility_id: Some(reset_token.facility_id),
                    payload: serde_json::json!({}),
                },
            )
            .await?;
        }

        Ok(completed)
    }

    pub async fn change_password(
        &self,
        authorization: hms_db::auth::WebAuthnActor,
        current_password: &str,
        new_password: &str,
    ) -> Result<ChangePasswordOutcome> {
        let user_id = authorization.user_id;
        let facility_id = authorization.facility_id;
        if facility_id != self.facility_id() {
            return Ok(ChangePasswordOutcome::UserNotFound);
        }
        if !password_meets_policy(new_password) {
            return Ok(ChangePasswordOutcome::WeakPassword);
        }

        let Some(user) = hms_db::auth::user_by_id(&self.inner.pool, user_id).await? else {
            return Ok(ChangePasswordOutcome::UserNotFound);
        };
        if user.facility_id != facility_id {
            return Ok(ChangePasswordOutcome::UserNotFound);
        }
        if !self
            .verify_password_bounded(&user.password_hash, current_password)
            .await?
        {
            return Ok(ChangePasswordOutcome::InvalidCurrentPassword);
        }

        let previous_hashes =
            hms_db::auth::password_hashes_for_user(&self.inner.pool, user_id, 5).await?;
        for hash in &previous_hashes {
            if self.verify_password_bounded(hash, new_password).await? {
                return Ok(ChangePasswordOutcome::PasswordReused);
            }
        }

        let new_password_hash = self.hash_password_bounded(new_password).await?;
        self.invalidate_auth_cache_for_user(facility_id, user_id);
        let changed = hms_db::auth::change_user_password_authorized(
            &self.inner.pool,
            facility_id,
            user_id,
            &user.password_hash,
            &new_password_hash,
            authorization,
        )
        .await?;

        Ok(if changed.is_some() {
            self.invalidate_auth_cache_for_user(facility_id, user_id);
            ChangePasswordOutcome::Changed
        } else {
            ChangePasswordOutcome::UserNotFound
        })
    }

    pub async fn list_auth_sessions(
        &self,
        user_id: Uuid,
        facility_id: Uuid,
        current_session_id: Uuid,
    ) -> Result<Vec<UserSessionRow>> {
        if facility_id != self.facility_id() {
            return Ok(Vec::new());
        }
        hms_db::auth::list_active_user_sessions(
            &self.inner.pool,
            facility_id,
            user_id,
            current_session_id,
            20,
        )
        .await
    }

    pub async fn revoke_auth_session(
        &self,
        user_id: Uuid,
        facility_id: Uuid,
        session_id: Uuid,
    ) -> Result<bool> {
        if facility_id != self.facility_id() {
            return Ok(false);
        }
        let revoked = hms_db::auth::revoke_user_session(
            &self.inner.pool,
            facility_id,
            user_id,
            session_id,
            "user_revoked",
        )
        .await?;
        if revoked {
            self.invalidate_auth_cache_for_session(facility_id, user_id, session_id);
        }
        Ok(revoked)
    }

    pub async fn revoke_other_auth_sessions(
        &self,
        user_id: Uuid,
        facility_id: Uuid,
        current_session_id: Uuid,
    ) -> Result<u64> {
        if facility_id != self.facility_id() {
            return Ok(0);
        }
        let revoked = hms_db::auth::revoke_other_user_sessions(
            &self.inner.pool,
            facility_id,
            user_id,
            current_session_id,
            "user_revoked_others",
        )
        .await?;
        if revoked > 0 {
            self.invalidate_auth_cache_for_user(facility_id, user_id);
        }
        Ok(revoked)
    }

    pub async fn deployment_capabilities(&self) -> Result<DeploymentCapabilities> {
        let features = hms_db::admin::effective_feature_flags(
            &self.inner.pool,
            self.facility_id(),
            self.inner.config.deployment_profile,
        )
        .await?;
        Ok(deployment_capabilities_from_features(
            self.inner.config.deployment_profile,
            self.facility_id(),
            &self.inner.config.facility_code,
            features,
        ))
    }

    fn auth_cache_ttl_until(
        &self,
        session_expires_at: DateTime<Utc>,
        clock: hms_domain::authorization_clock::AuthorizationClock,
    ) -> Option<Duration> {
        let remaining = clock.remaining_until(session_expires_at)?;
        if remaining.is_zero() {
            return None;
        }
        Some(
            remaining
                .min(self.inner.config.access_token_ttl)
                .min(AUTH_CACHE_MAX_TTL),
        )
    }

    fn session_deadlines(
        &self,
        existing_session_started_at: Option<DateTime<Utc>>,
        existing_absolute_expires_at: Option<DateTime<Utc>>,
        now: DateTime<Utc>,
    ) -> Result<Option<SessionDeadlines>> {
        let session_started_at = existing_session_started_at.unwrap_or(now);
        let absolute_expires_at = match existing_absolute_expires_at {
            Some(expires_at) => expires_at,
            None => {
                now + chrono::Duration::from_std(self.inner.config.session_absolute_timeout)
                    .context("session absolute timeout converts to chrono duration")?
            }
        };
        if absolute_expires_at <= now {
            return Ok(None);
        }

        let idle_window_expires_at = now
            + chrono::Duration::from_std(self.inner.config.session_idle_timeout)
                .context("session idle timeout converts to chrono duration")?;
        let idle_expires_at = idle_window_expires_at.min(absolute_expires_at);
        let refresh_window_expires_at = now
            + chrono::Duration::from_std(self.inner.config.refresh_token_ttl)
                .context("refresh token ttl converts to chrono duration")?;
        let refresh_expires_at = refresh_window_expires_at
            .min(idle_expires_at)
            .min(absolute_expires_at);
        if refresh_expires_at <= now {
            return Ok(None);
        }

        Ok(Some(SessionDeadlines {
            session_started_at,
            idle_expires_at,
            absolute_expires_at,
            refresh_expires_at,
        }))
    }

    pub(crate) fn prepare_session(
        &self,
        user: &UserAccount,
        session_family_id: Option<Uuid>,
        rotated_from_session_id: Option<Uuid>,
        device_label: Option<&str>,
        existing_session_started_at: Option<DateTime<Utc>>,
        existing_absolute_expires_at: Option<DateTime<Utc>>,
        refresh_clock: Option<hms_domain::authorization_clock::AuthorizationClock>,
    ) -> Result<Option<SessionMaterial>> {
        let session_id = Uuid::new_v4();
        let session_family_id = session_family_id.unwrap_or(session_id);
        let refresh_token = generate_secret_token();
        let csrf_token = generate_secret_token();
        let Some(deadlines) = self.session_deadlines(
            existing_session_started_at,
            existing_absolute_expires_at,
            refresh_clock
                .map_or_else(|| Some(Utc::now()), |clock| clock.now())
                .ok_or_else(|| anyhow::anyhow!("Authentication clock unavailable"))?,
        )?
        else {
            return Ok(None);
        };

        let session = NewRefreshSession {
            token_hash: hash_refresh_token(&refresh_token),
            session_id,
            session_family_id,
            rotated_from_session_id,
            user_id: user.id,
            facility_id: user.facility_id,
            session_version: user.session_version,
            permission_version_at_issue: user.permission_version,
            csrf_token_hash: hash_refresh_token(&csrf_token),
            expires_at: deadlines.refresh_expires_at,
            session_started_at: deadlines.session_started_at,
            idle_expires_at: deadlines.idle_expires_at,
            absolute_expires_at: deadlines.absolute_expires_at,
            device_label: device_label.map(ToOwned::to_owned),
        };
        Ok(Some(SessionMaterial {
            session,
            refresh_token,
            csrf_token,
        }))
    }
    pub(crate) async fn finish_session(
        &self,
        user: &UserAccount,
        material: SessionMaterial,
    ) -> Result<Option<LoginOutcome>> {
        let SessionMaterial {
            session,
            refresh_token,
            csrf_token,
        } = material;
        let session_id = session.session_id;
        // The session write has committed. Read the password proof and current
        // authorization together on the auth pool. A redundant clinical-pool read
        // can time out after commit and leave a valid login without a response.
        let facts = self
            .request_context_facts(user.id, user.facility_id, session_id)
            .await?
            .ok_or(FactorError::AuthorizationExpired)?;
        let Some(password_verified_at) = session_password_proof(&facts)? else {
            return Ok(None);
        };
        let Some(cache_key) = AuthCacheKey::from_user_account(user, session_id) else {
            return Ok(None);
        };
        let access_token = issue_access_token(
            &self.inner.config.jwt_secret,
            user.id,
            session_id,
            user.facility_id,
            cache_key.active_profile.clone(),
            user.permission_version,
            user.session_version,
            password_verified_at,
            self.inner.config.access_token_ttl,
        )
        .context("failed to issue access token")?;
        let claims = self.verify_access_token(&access_token)?;
        if !auth_user_matches_claims(&facts.user, &claims) {
            return Ok(None);
        }
        let mut auth_user = facts.user.clone();
        install_response_clock(&mut auth_user, facts.authorization_clock, &claims)?;
        if let Some(ttl) =
            self.auth_cache_ttl_until(facts.cache_expires_at, facts.authorization_clock)
        {
            self.inner
                .auth_cache
                .put_user(cache_key.clone(), auth_user.clone(), ttl);
            self.inner
                .auth_cache
                .put_request_context(cache_key, facts, ttl);
        }

        Ok(Some(LoginOutcome {
            ordinary_confirmation: None,
            access_token,
            refresh_token,
            csrf_token,
            session_id,
            refresh_expires_at: session.expires_at,
            session_idle_expires_at: session.idle_expires_at,
            session_absolute_expires_at: session.absolute_expires_at,
            access_token_expires_in_seconds: self.inner.config.access_token_ttl.as_secs(),
            user: auth_user,
        }))
    }
    pub(crate) async fn issue_session_for_user(
        &self,
        user: &UserAccount,
        family: Option<Uuid>,
        old: Option<Uuid>,
        device: Option<&str>,
        started: Option<DateTime<Utc>>,
        absolute: Option<DateTime<Utc>>,
        request: Option<String>,
        password_at: DateTime<Utc>,
    ) -> Result<Option<LoginOutcome>> {
        let Some(material) =
            self.prepare_session(user, family, old, device, started, absolute, None)?
        else {
            return Ok(None);
        };
        hms_db::auth::assurance::insert_password_session(
            &self.inner.pool,
            user,
            &material.session,
            request.as_deref(),
            password_at,
        )
        .await?;
        self.finish_session(user, material).await
    }

    pub(crate) fn webauthn_config(&self) -> hms_auth::WebAuthnConfig {
        self.inner.config.webauthn.clone()
    }
    pub(crate) async fn auth_crypto_permit(&self) -> Result<OwnedSemaphorePermit> {
        self.inner
            .password_work_limiter
            .clone()
            .acquire_owned()
            .await
            .context("authentication work limiter closed")
    }
    pub(crate) async fn existing_session_outcome(
        &self,
        user_id: Uuid,
        session_id: Uuid,
    ) -> Result<Option<LoginOutcome>> {
        let Some(user) = hms_db::auth::user_by_id(&self.inner.pool, user_id).await? else {
            return Ok(None);
        };
        let (password, expires, idle, absolute) = hms_db::auth::assurance::token_facts(
            &self.inner.pool,
            user.facility_id,
            user.id,
            session_id,
        )
        .await?;
        let session = NewRefreshSession {
            token_hash: String::new(),
            session_id,
            session_family_id: session_id,
            rotated_from_session_id: None,
            user_id: user.id,
            facility_id: user.facility_id,
            session_version: user.session_version,
            permission_version_at_issue: user.permission_version,
            csrf_token_hash: String::new(),
            expires_at: expires,
            session_started_at: password,
            idle_expires_at: idle,
            absolute_expires_at: absolute,
            device_label: None,
        };
        self.finish_session(
            &user,
            SessionMaterial {
                session,
                refresh_token: String::new(),
                csrf_token: String::new(),
            },
        )
        .await
    }
    pub(crate) async fn hash_password_bounded(&self, password: &str) -> Result<String> {
        let permit = self
            .inner
            .password_work_limiter
            .clone()
            .acquire_owned()
            .await
            .context("password work limiter closed")?;
        let password = password.to_owned();
        // A JoinError may contain the panic payload. Never retain it in
        // the error chain of a password operation.
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            hash_password(&password)
        })
        .await
        .map_err(|_| anyhow::anyhow!("password hash task failed"))?
    }

    async fn verify_password_bounded(&self, hash: &str, password: &str) -> Result<bool> {
        let permit = self
            .inner
            .password_work_limiter
            .clone()
            .acquire_owned()
            .await
            .context("password work limiter closed")?;
        let hash = hash.to_owned();
        let password = password.to_owned();
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            verify_password(&hash, &password)
        })
        .await
        .map_err(|_| anyhow::anyhow!("password verify task failed"))
    }

    pub(crate) async fn verify_login_password_bounded(
        &self,
        user: &UserAccount,
        password: &str,
    ) -> Result<Option<(bool, OwnedSemaphorePermit, DateTime<Utc>)>> {
        let permit = self
            .inner
            .password_work_limiter
            .clone()
            .acquire_owned()
            .await
            .context("password work limiter closed")?;
        // Reserve atomically after CPU admission. The durable reservation
        // counts against every API instance before credential work begins.
        let Some(reservation) = hms_db::auth::reserve_login_attempt(
            &self.inner.pool,
            user.facility_id,
            "auth_user",
            Some(user.id),
        )
        .await?
        else {
            return Ok(None);
        };
        let admitted_at = reservation.admitted_at();
        let hash = user.password_hash.clone();
        let password = password.to_owned();
        let (matches, permit, reservation) = tokio::task::spawn_blocking(move || {
            (verify_password(&hash, &password), permit, reservation)
        })
        .await
        .map_err(|_| anyhow::anyhow!("password verify task failed"))?;
        if !hms_db::auth::complete_login_attempt(&self.inner.pool, reservation, !matches).await? {
            return Ok(None);
        }
        Ok(Some((matches, permit, admitted_at)))
    }
}

fn verify_password(hash: &str, password: &str) -> bool {
    let Ok(hash) = PasswordHash::new(hash) else {
        return false;
    };

    Argon2::default()
        .verify_password(password.as_bytes(), &hash)
        .is_ok()
}

fn can_separate_policy_read(error: &anyhow::Error) -> bool {
    match error.downcast_ref::<sqlx::Error>() {
        Some(sqlx::Error::Database(db)) => {
            matches!(db.code().as_deref(), Some("42P01" | "42703" | "42501"))
        }
        Some(sqlx::Error::ColumnDecode { .. } | sqlx::Error::Decode(_)) => true,
        _ => error.is::<serde_json::Error>(),
    }
}

fn session_password_proof(
    facts: &RequestContextAuthFacts,
) -> Result<Option<DateTime<Utc>>, FactorError> {
    // Count time spent reading against the hard session deadline. Factor
    // evidence may expire earlier without ending ordinary access.
    facts
        .authorization_clock
        .remaining_until(facts.session_expires_at)
        .ok_or(FactorError::AuthorizationExpired)?;
    // Elapsed query time cannot make a future proof admissible.
    Ok(facts
        .password_verified_at_admitted
        .then_some(facts.password_verified_at))
}

fn auth_user_matches_claims(user: &AuthUser, claims: &AccessClaims) -> bool {
    user.id == claims.sub
        && user.facility_id == claims.facility_id
        && user.session_version == claims.session_version
        && user.permission_version == claims.permission_version
        && deployment_profile_claim_value(user.active_profile).as_deref()
            == Some(claims.active_profile.as_str())
}

fn deployment_profile_claim_value(profile: DeploymentProfile) -> Option<String> {
    serde_json::to_value(profile)
        .ok()
        .and_then(|value| value.as_str().map(ToOwned::to_owned))
}

async fn close_pool(pool: &hms_db::PgPool) {
    pool.close().await;
    // SQLx 0.8 drains idle sockets before waiting for the last permit. An
    // in-flight release ping can put one back while close waits. Once all
    // permits are returned, a second drain can finish without new checkouts.
    if pool.size() != 0 {
        pool.close().await;
    }
}

fn application_pool_min_connections(environment: &str) -> (u32, u32) {
    match environment {
        "staging" | "production" => (2, 1),
        _ => (0, 0),
    }
}

fn auth_pool_max_connections(database_max_connections: u32) -> u32 {
    (database_max_connections / 2)
        .clamp(2, 8)
        .min(database_max_connections.max(1))
}

async fn warm_hot_read_query_shapes(
    pool: &hms_db::PgPool,
    background_pool: &hms_db::PgPool,
    facility_id: Uuid,
) {
    use hms_db::patients::{PatientListOrdering, PatientListSortField, SortDirection};

    let warmup = async {
        hms_db::patients::list_patient_registry(
            pool,
            facility_id,
            None,
            21,
            hms_db::patients::PatientRegistryFilters::default(),
            hms_db::patients::PatientListOrdering::default(),
        )
        .await?;
        hms_db::patients::list_patient_registry(
            pool,
            facility_id,
            None,
            21,
            hms_db::patients::PatientRegistryFilters {
                search: Some("hms".to_owned()),
                ..Default::default()
            },
            hms_db::patients::PatientListOrdering::default(),
        )
        .await?;
        let registry_sort_warmups = [
            PatientListSortField::PatientCode,
            PatientListSortField::DisplayName,
            PatientListSortField::DateOfBirth,
            PatientListSortField::Sex,
            PatientListSortField::Status,
        ];
        for sort_field in registry_sort_warmups {
            for direction in [SortDirection::Asc, SortDirection::Desc] {
                hms_db::patients::list_patient_registry(
                    pool,
                    facility_id,
                    None,
                    21,
                    hms_db::patients::PatientRegistryFilters {
                        status: Some(PatientAdministrativeStatus::Active),
                        ..Default::default()
                    },
                    PatientListOrdering {
                        field: sort_field,
                        direction,
                    },
                )
                .await?;
            }
        }
        hms_db::search::omni_search(
            background_pool,
            OmniSearchFilters {
                facility_id,
                user_id: Uuid::nil(),
                query: Some("General".to_owned()),
                types: vec![
                    SearchResourceType::Patients,
                    SearchResourceType::Appointments,
                    SearchResourceType::Laboratory,
                ],
                limit_per_group: 8,
                permission_codes: vec![
                    PermissionCode::PatientDemographicsView,
                    PermissionCode::AppointmentView,
                    PermissionCode::LaboratoryOrderManage,
                    PermissionCode::LaboratoryResultVerify,
                    PermissionCode::ClinicalDocumentationView,
                ],
                feature_keys: vec![
                    FeatureKey::Patients,
                    FeatureKey::Appointments,
                    FeatureKey::Encounters,
                    FeatureKey::Laboratory,
                ],
                patient_visibility: vec![PatientDataVisibility::Demographics],
            },
        )
        .await?;
        anyhow::Ok(())
    };

    match timeout(HOT_READ_QUERY_SHAPE_WARMUP_TIMEOUT, warmup).await {
        Ok(Ok(())) => {}
        Ok(Err(_)) => {
            warn!("hot read query shape warmup failed");
        }
        Err(_) => {
            warn!("hot read query shape warmup timed out");
        }
    }
}

async fn postgres_ready(pool: &hms_db::PgPool, deadline: tokio::time::Instant) -> bool {
    // Bound checkout (including the transaction-state check) and SQL together.
    // SQLx try_acquire would bypass the checkout hook.
    matches!(
        timeout_at(deadline, sqlx::query("SELECT 1").fetch_one(pool)).await,
        Ok(Ok(_))
    )
}

async fn redis_ready(redis_addr: Option<&str>, deadline: tokio::time::Instant) -> Option<bool> {
    Some(matches!(
        timeout_at(deadline, TcpStream::connect(redis_addr?)).await,
        Ok(Ok(_))
    ))
}

fn record_readiness_metrics(ready: bool, dependencies: &[DependencyReadiness]) {
    hms_observability::set_gauge("hms_api_health_ready", bool_as_gauge(ready), &[]);
    for dependency in dependencies {
        hms_observability::set_gauge(
            "hms_api_dependency_ready",
            bool_as_gauge(dependency.ready),
            &[("dependency", dependency.name.as_str())],
        );
    }
}

fn bool_as_gauge(value: bool) -> f64 {
    if value {
        1.0
    } else {
        0.0
    }
}

fn password_meets_policy(password: &str) -> bool {
    password.len() >= 12
        && password.chars().any(char::is_uppercase)
        && password.chars().any(char::is_lowercase)
        && password.chars().any(|value| value.is_ascii_digit())
        && password.chars().any(|value| !value.is_ascii_alphanumeric())
}

pub(crate) fn csrf_compare_hash(token: &str) -> String {
    hash_refresh_token(token)
}

#[cfg(test)]
mod pool_tests {
    use super::{application_pool_min_connections, timeout, AppState, Config, Duration};

    #[test]
    fn only_staging_and_production_keep_main_and_auth_connections_warm() {
        for environment in ["staging", "production"] {
            assert_eq!(application_pool_min_connections(environment), (2, 1));
        }
        for environment in ["development", "test", "unknown"] {
            assert_eq!(application_pool_min_connections(environment), (0, 0));
        }
    }

    #[tokio::test]
    async fn runtime_pools_keep_independent_limits_readiness_and_shutdown() {
        let database = hms_db::test_support::TestDatabase::create().unwrap();
        let mut config = Config::for_tests_with_database_url(database.database_url().to_owned());
        config.database_max_connections = 1;
        config.background_database_max_connections = 1;
        config.database_statement_timeout_ms = 1_700;
        config.background_database_statement_timeout_ms = 4_100;
        let state = AppState::new(config).await.unwrap();
        let clone = state.clone();
        for (pool, expected_ms) in [
            (state.db_pool(), 1_700),
            (state.auth_pool(), 1_700),
            (state.background_pool(), 4_100),
        ] {
            assert_eq!(pool.options().get_max_connections(), 1);
            assert_eq!(pool.options().get_min_connections(), 0);
            let actual_ms: i32 = sqlx::query_scalar(
                "SELECT setting::integer FROM pg_catalog.pg_settings WHERE name = 'statement_timeout'",
            )
            .fetch_one(pool)
            .await
            .unwrap();
            assert_eq!(actual_ms, expected_ms);
        }

        // A single occupied background slot cannot make a serving API unready.
        let background = state.background_pool().acquire().await.unwrap();
        assert_eq!(state.background_postgres_pool_idle(), 0);
        assert!(
            timeout(Duration::from_secs(2), clone.readiness_snapshot())
                .await
                .unwrap()
                .ready
        );
        let clinical = state.db_pool().acquire().await.unwrap();
        timeout(
            Duration::from_secs(2),
            hms_db::network::get_policy(state.auth_pool(), state.facility_id()),
        )
        .await
        .unwrap()
        .unwrap();
        drop(background);
        // Saturation of the serving pool must be reported despite a healthy
        // background pool. Overlapping callers share a check and its budget.
        let pending = state.readiness_probe();
        assert!(std::sync::Arc::ptr_eq(&pending, &clone.readiness_probe()));
        let (first, second) = timeout(Duration::from_secs(2), async {
            tokio::join!(state.readiness_snapshot(), clone.readiness_snapshot())
        })
        .await
        .unwrap();
        assert!(pending.snapshot.initialized());
        for snapshot in [first, second] {
            assert!(!snapshot.ready);
            assert_eq!(snapshot.dependencies[0].name, "postgres");
            assert!(!snapshot.dependencies[0].ready);
        }
        drop(clinical);
        // Even if a caller retains the old probe, a new check observes recovery.
        assert!(clone.readiness_snapshot().await.ready);
        state.auth_pool().close().await;
        assert!(!clone.readiness_snapshot().await.ready);

        timeout(Duration::from_secs(5), state.close_pools())
            .await
            .unwrap();
        for pool in [clone.db_pool(), clone.auth_pool(), clone.background_pool()] {
            assert!(pool.is_closed());
            assert_eq!(pool.size(), 0);
        }
    }
}

// Day-sensitive fluid assessments must never reuse the previous UTC day's board.
fn ward_board_cache_day(at: DateTime<Utc>) -> chrono::NaiveDate {
    at.date_naive()
}
#[cfg(test)]
mod fluid_cache_tests {
    use super::*;
    #[test]
    fn ward_board_cache_rolls_at_utc_midnight_without_fragmenting_same_day_reads() {
        let before = DateTime::parse_from_rfc3339("2026-10-15T23:59:59Z")
            .unwrap()
            .with_timezone(&Utc);
        let base = WardBoardCacheKey {
            utc_day: ward_board_cache_day(before),
            facility_id: Uuid::nil(),
            user_id: Uuid::nil(),
            session_version: 1,
            permission_version: 1,
            active_profile: DeploymentProfile::Hospital,
            permission_codes: vec![],
            ward_id: None,
            page_size: 25,
        };
        let same = WardBoardCacheKey {
            utc_day: ward_board_cache_day(before - chrono::Duration::hours(1)),
            ..base.clone()
        };
        let next = WardBoardCacheKey {
            utc_day: ward_board_cache_day(before + chrono::Duration::seconds(1)),
            ..base.clone()
        };
        let mut cached = HashMap::new();
        cached.insert(base, "yesterday's derived conditions");
        assert_eq!(cached.get(&same), Some(&"yesterday's derived conditions"));
        assert_eq!(cached.get(&next), None);
    }
}

// Re-evaluate a returned snapshot at this request's existing version-probe sample.
// This never mutates a stored cache value, cache key, revision or expiry.
fn refresh_security_clock(
    user: &mut AuthUser,
    clock: hms_domain::authorization_clock::AuthorizationClock,
) {
    let proof = &user.auth_security.session_assurance;
    user.auth_security.privileged_actions_allowed = !user.auth_security.passkey_required
        || (proof
            .verified_at
            .is_some_and(|at| clock.admits_verified_at(at))
            && clock
                .now()
                .is_some_and(|now| proof.is_fresh_passkey_at(now)));
}

#[cfg(test)]
mod clock_cache_tests {
    use super::*;
    use hms_domain::authorization_clock::AuthorizationClock;

    #[test]
    fn session_issuance_uses_original_password_admission_and_aged_session_deadline() {
        let observed = DateTime::<Utc>::from_timestamp(1_700_000_000, 0).unwrap();
        let mut facts = RequestContextAuthFacts {
            authorization_clock: AuthorizationClock::new(
                observed,
                Instant::now() - Duration::from_secs(2),
            ),
            user: AuthUser {
                role: None,
                id: Uuid::from_u128(1),
                facility_id: Uuid::from_u128(2),
                email: String::new(),
                display_name: String::new(),
                facility_code: String::new(),
                active_profile: DeploymentProfile::Hospital,
                permissions: vec![],
                features: vec![],
                patient_visibility: vec![],
                session_version: 1,
                permission_version: 1,
                password_change_required: false,
                auth_security: hms_domain::auth::AuthSecurityState::from_permissions(&[], false, 0),
            },
            feature_flags: HashMap::new(),
            active_authorities: vec![],
            feature_entitlements_updated_at: None,
            session_expires_at: observed + chrono::Duration::minutes(30),
            cache_expires_at: observed + chrono::Duration::seconds(1),
            password_verified_at: observed,
            password_verified_at_admitted: true,
        };
        // An expired factor cache cannot terminate an otherwise live session.
        assert_eq!(session_password_proof(&facts), Ok(Some(observed)));
        // Query time cannot turn a future password into valid evidence.
        facts.password_verified_at = observed + chrono::Duration::microseconds(1);
        facts.password_verified_at_admitted = false;
        assert_eq!(session_password_proof(&facts), Ok(None));
        // The session expired while the query was in flight.
        facts.password_verified_at = observed;
        facts.password_verified_at_admitted = true;
        facts.session_expires_at = facts.cache_expires_at;
        assert_eq!(
            session_password_proof(&facts),
            Err(FactorError::AuthorizationExpired)
        );
    }

    #[tokio::test]
    async fn committed_login_uses_live_auth_pool_when_clinical_pool_is_unavailable() {
        let (database, pool) =
            hms_db::test_support::TestDatabase::provisioned(DeploymentProfile::Hospital)
                .await
                .unwrap();
        let mut config = Config::for_tests_with_database_url(database.database_url().to_owned());
        config.auto_migrate = false;
        config.provision_baseline = false;
        let state = AppState::new(config).await.unwrap();
        let account =
            hms_db::auth::user_by_id(&pool, Uuid::from_u128(hms_db::provision::LIMITED_USER_ID))
                .await
                .unwrap()
                .unwrap();
        let verified_at = sqlx::query_scalar("SELECT clock_timestamp() - interval '2 minutes'")
            .fetch_one(&pool)
            .await
            .unwrap();
        let material = state
            .prepare_session(&account, None, None, None, None, None, None)
            .unwrap()
            .unwrap();
        let session = material.session.clone();
        hms_db::auth::assurance::insert_password_session(
            state.db_pool(),
            &account,
            &session,
            None,
            verified_at,
        )
        .await
        .unwrap();

        // Lose the clinical pool only after the session and audit have committed.
        state.db_pool().close().await;
        assert!(!state.auth_pool().is_closed());
        let outcome = state
            .finish_session(&account, material)
            .await
            .unwrap()
            .expect("live session can be hydrated from the independent auth pool");
        let claims = state.verify_access_token(&outcome.access_token).unwrap();
        assert_eq!(claims.auth_time, Some(verified_at.timestamp() as usize));
        assert!(claims.session_id == session.session_id);
        assert!(outcome.user.password_change_required);

        // A warm cache cannot stand in for the live read after a remote logout.
        assert!(hms_db::auth::revoke_refresh_session(
            &pool,
            &session.token_hash,
            &session.csrf_token_hash,
            "logout",
        )
        .await
        .unwrap());
        let stale = SessionMaterial {
            session,
            refresh_token: outcome.refresh_token,
            csrf_token: outcome.csrf_token,
        };
        assert!(matches!(
            state.finish_session(&account, stale).await,
            Err(error) if matches!(
                error.downcast_ref::<FactorError>(),
                Some(FactorError::AuthorizationExpired)
            )
        ));
        state.close_pools().await;
        pool.close().await;
    }

    #[tokio::test]
    async fn cold_user_waiter_rejects_a_session_revoked_before_hydration_finishes() {
        let (database, pool) =
            hms_db::test_support::TestDatabase::provisioned(DeploymentProfile::Hospital)
                .await
                .unwrap();
        let mut config = Config::for_tests_with_database_url(database.database_url().to_owned());
        config.auto_migrate = false;
        config.provision_baseline = false;
        let state = AppState::new(config).await.unwrap();
        let account =
            hms_db::auth::user_by_id(&pool, Uuid::from_u128(hms_db::provision::LIMITED_USER_ID))
                .await
                .unwrap()
                .unwrap();
        let at = sqlx::query_scalar("SELECT clock_timestamp()")
            .fetch_one(&pool)
            .await
            .unwrap();
        let session = state
            .issue_session_for_user(&account, None, None, None, None, None, None, at)
            .await
            .unwrap()
            .unwrap();
        let claims = state.verify_access_token(&session.access_token).unwrap();
        assert!(state.auth_user_for_claims(&claims).await.unwrap().is_some());
        state.invalidate_auth_cache_for_user(claims.facility_id, claims.sub);

        // Hold the real single-flight lock until the request has joined it.
        let key = AuthCacheKey::from_claims(&claims);
        let cache = &state.inner.auth_cache;
        let lock = cache.hydration_lock(&key);
        let guard = lock.lock().await;
        let owners = Arc::strong_count(&lock);
        let waiting = state.auth_user_for_claims(&claims);
        tokio::pin!(waiting);
        tokio::select! {
            _ = &mut waiting => panic!("cold lookup returned before hydration"),
            ready = timeout(Duration::from_secs(2), async {
                while Arc::strong_count(&lock) == owners {
                    tokio::task::yield_now().await;
                }
            }) => ready.expect("cold lookup joins the hydration lock"),
        }
        // A competing hydrator obtained a valid user before a remote logout.
        // Its late cache publication must not revive the revoked session.
        assert!(hms_db::auth::revoke_refresh_session(
            &pool,
            &hash_refresh_token(&session.refresh_token),
            &hash_refresh_token(&session.csrf_token),
            "logout",
        )
        .await
        .unwrap());
        cache.put_user(key, session.user, Duration::from_secs(30));
        drop(guard);
        assert!(waiting.await.unwrap().is_none());
        state.close_pools().await;
        pool.close().await;
    }

    #[test]
    fn invalidation_rejects_an_older_in_flight_publication() {
        let cache = super::HotReadCache::new(1);
        let observed = *cache.generation.read().unwrap();
        cache.invalidate(|| cache.patient_list.clear());
        cache.publish(observed, || panic!("stale read published"));
        let current = *cache.generation.read().unwrap();
        let mut published = false;
        cache.publish(current, || published = true);
        assert!(published);
    }

    #[test]
    fn returned_cache_clone_keeps_stored_monotonic_expiry_and_observation() {
        let original_started = Instant::now();
        let original_at = Utc::now();
        let original = AuthorizationClock::new(original_at, original_started);
        let expires = Instant::now() + Duration::from_secs(30);
        let entries = RwLock::new(HashMap::from([(
            1u8,
            CachedValue {
                value: original,
                expires_at: expires,
                last_accessed_tick: AtomicU64::new(0),
            },
        )]));
        let mut returned = cache_get(&entries, &1, 1).unwrap();
        assert_eq!(returned.observed_at(), original_at);
        returned =
            AuthorizationClock::new(original_at + chrono::Duration::seconds(10), Instant::now());
        assert!(returned.observed_at() > original_at);
        let stored = entries.read().unwrap();
        assert_eq!(stored.get(&1).unwrap().expires_at, expires);
        assert_eq!(stored.get(&1).unwrap().value.observed_at(), original_at);
        drop(stored);
        entries.write().unwrap().get_mut(&1).unwrap().expires_at =
            Instant::now() - Duration::from_nanos(1);
        assert!(
            cache_get(&entries, &1, 2).is_none(),
            "fresh clone cannot renew expired stored entry"
        );
    }
}

#[cfg(test)]
mod refresh_clock_tests {
    use super::*;
    use hms_domain::authorization_clock::AuthorizationClock;
    fn session(deadline: DateTime<Utc>) -> hms_db::auth::RefreshSessionRow {
        hms_db::auth::RefreshSessionRow {
            session_id: Uuid::new_v4(),
            session_family_id: Uuid::new_v4(),
            user_id: Uuid::new_v4(),
            facility_id: Uuid::new_v4(),
            session_version: 1,
            permission_version_at_issue: 1,
            csrf_token_hash: String::new(),
            expires_at: deadline,
            session_started_at: deadline - chrono::Duration::hours(1),
            idle_expires_at: deadline,
            absolute_expires_at: deadline,
            revoked_at: None,
            device_label: None,
        }
    }
    #[test]
    fn refresh_database_current_deadline_ignores_unrelated_ahead_host() {
        let host = Utc::now();
        let database = host - chrono::Duration::hours(1);
        assert!(refresh_deadlines_current(
            &session(database + chrono::Duration::minutes(15)),
            AuthorizationClock::new(database, Instant::now())
        ));
    }
    #[test]
    fn refresh_expired_database_deadline_stays_expired_with_behind_host() {
        let host = Utc::now();
        let database = host + chrono::Duration::hours(1);
        assert!(!refresh_deadlines_current(
            &session(database - chrono::Duration::minutes(1)),
            AuthorizationClock::new(database, Instant::now())
        ));
    }
}

fn refresh_deadlines_current(
    session: &hms_db::auth::RefreshSessionRow,
    clock: hms_domain::authorization_clock::AuthorizationClock,
) -> bool {
    clock
        .remaining_until(
            session
                .expires_at
                .min(session.idle_expires_at)
                .min(session.absolute_expires_at),
        )
        .is_some()
}

fn install_response_clock(
    user: &mut AuthUser,
    clock: hms_domain::authorization_clock::AuthorizationClock,
    claims: &AccessClaims,
) -> Result<()> {
    let window = crate::auth_clock::window(claims)
        .ok_or_else(|| anyhow::anyhow!("Authentication clock unavailable"))?;
    user.auth_security.auth_clock = Some(
        crate::auth_clock::observation(clock.observed_at(), Some(window))
            .ok_or_else(|| anyhow::anyhow!("Authentication clock unavailable"))?,
    );
    Ok(())
}
