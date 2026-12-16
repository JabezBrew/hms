use axum::extract::ws::{Message, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Response};
use axum::Json;
use hms_domain::dashboard::{
    AdminCapacityQuery, AdminCapacitySummary, DashboardSnapshot, MarkNotificationReadRequest,
    NotificationCounts, NotificationListItem, NotificationListQuery, RealtimeChannelKind,
    RealtimeSubscribeQuery, RealtimeSubscription,
};
use serde::Deserialize;
use uuid::Uuid;

use crate::error::{ApiError, ApiErrorResponse};
use crate::extractors::RequestContext;
use crate::response::{ListResponse, ObjectResponse};
use crate::services::dashboard::realtime::{self, AuthorizationReplay, Target, PROTOCOL};
use crate::state::AppState;

#[utoipa::path(get, path = "/api/v2/dashboards/snapshot", operation_id = "getDashboardSnapshot", tag = "dashboards", security(("bearerAuth" = [])), responses((status = 200, body = ObjectResponse<DashboardSnapshot>), (status = 304, description = "Not Modified"), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn dashboard_snapshot(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    Ok(state
        .dashboard_service()
        .dashboard_snapshot_bytes(&user)
        .await?
        .into_response_for(&headers))
}

#[utoipa::path(get, path = "/api/v2/dashboards/admin-v2/capacity", operation_id = "getAdminDashboardV2Capacity", tag = "dashboards", security(("bearerAuth" = [])), params(AdminCapacityQuery), responses((status = 200, body = ObjectResponse<AdminCapacitySummary>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn admin_capacity_summary(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<AdminCapacityQuery>,
) -> Result<Json<ObjectResponse<AdminCapacitySummary>>, ApiError> {
    Ok(Json(
        state
            .dashboard_service()
            .admin_capacity_summary(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/notifications", operation_id = "getNotifications", tag = "notifications", security(("bearerAuth" = [])), params(NotificationListQuery), responses((status = 200, body = ListResponse<NotificationListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_notifications(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Query(query): Query<NotificationListQuery>,
) -> Result<Json<ListResponse<NotificationListItem>>, ApiError> {
    Ok(Json(
        state
            .dashboard_service()
            .list_notifications(&user, query)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/notifications/counts", operation_id = "getNotificationCounts", tag = "notifications", security(("bearerAuth" = [])), responses((status = 200, body = ObjectResponse<NotificationCounts>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn notification_counts(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
) -> Result<Json<ObjectResponse<NotificationCounts>>, ApiError> {
    Ok(Json(
        state.dashboard_service().notification_counts(&user).await?,
    ))
}

#[utoipa::path(post, path = "/api/v2/notifications/{id}/read", operation_id = "postNotificationRead", tag = "notifications", security(("bearerAuth" = [])), request_body = MarkNotificationReadRequest, responses((status = 200, body = ObjectResponse<NotificationListItem>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse), (status = 404, body = ApiErrorResponse)))]
pub async fn mark_notification_read(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    Path(id): Path<Uuid>,
    Json(payload): Json<MarkNotificationReadRequest>,
) -> Result<Json<ObjectResponse<NotificationListItem>>, ApiError> {
    Ok(Json(
        state
            .dashboard_service()
            .mark_notification_read(&user, id, payload)
            .await?,
    ))
}

#[utoipa::path(get, path = "/api/v2/realtime/subscriptions", operation_id = "getRealtimeSubscriptions", tag = "realtime", security(("bearerAuth" = [])), responses((status = 200, body = ListResponse<RealtimeSubscription>), (status = 401, body = ApiErrorResponse), (status = 403, body = ApiErrorResponse)))]
pub async fn list_realtime_subscriptions(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
) -> Result<Json<ListResponse<RealtimeSubscription>>, ApiError> {
    Ok(Json(
        state.dashboard_service().list_realtime_subscriptions(&user),
    ))
}

#[derive(Deserialize)]
pub(crate) struct RealtimeUpgradeQuery {
    channel_kind: Option<RealtimeChannelKind>,
    ward_id: Option<Uuid>,
    order_id: Option<Uuid>,
    #[serde(default)]
    continuous: bool,
    #[serde(default)]
    patches: bool,
}

pub(crate) async fn realtime_ws(
    State(state): State<AppState>,
    RequestContext(user): RequestContext,
    replay: AuthorizationReplay,
    Query(query): Query<RealtimeUpgradeQuery>,
    ws: WebSocketUpgrade,
) -> Result<impl IntoResponse, ApiError> {
    let dashboard = state.dashboard_service();
    let stream = dashboard.prepare_realtime_stream(
        &user,
        RealtimeSubscribeQuery {
            channel_kind: query.channel_kind,
        },
    )?;
    let ws = ws.protocols([PROTOCOL]);
    if query.continuous {
        let target = Target::authorize_selection(
            &state,
            &user,
            stream.channel_kind,
            query.ward_id,
            query.order_id,
        )
        .await?;
        let lease = state.realtime_hub().join(state.clone(), &user, target)?;
        return Ok(ws
            .max_message_size(256)
            .max_frame_size(256)
            .write_buffer_size(0)
            .max_write_buffer_size(4096)
            .on_upgrade(move |socket| {
                realtime::run_stream(
                    socket,
                    dashboard,
                    replay,
                    lease,
                    stream,
                    target,
                    query.patches,
                )
            }));
    }
    Ok(ws.on_upgrade(move |mut socket| async move {
        let Some(subscription_id) = dashboard
            .audit_realtime_open(stream.user_id, &stream.channel_name, stream.channel_kind)
            .await
        else {
            return;
        };
        // Even the legacy metadata-only response must recheck the bearer
        // and network policy after the asynchronous upgrade and audit.
        let remaining = replay
            .authorize_snapshot(&state, stream.channel_kind)
            .await
            .ok()
            .as_ref()
            .and_then(realtime::authorization_remaining);
        if let (Some(budget), Ok(serialized)) = (remaining, serde_json::to_string(&stream.message))
        {
            realtime::send(&mut socket, Message::Text(serialized), budget).await;
        }
        dashboard.audit_realtime_close(subscription_id).await;
    }))
}
