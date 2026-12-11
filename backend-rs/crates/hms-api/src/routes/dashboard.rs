use std::sync::Arc;

use axum::routing::get;
use axum::{Extension, Router};

use crate::handlers::dashboard;
use crate::services::dashboard::realtime::{Hub, ROUTE};
use crate::state::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/v2/dashboards/admin-v2/capacity",
            get(dashboard::admin_capacity_summary),
        )
        .route(
            "/api/v2/dashboards/snapshot",
            get(dashboard::dashboard_snapshot),
        )
        .route("/api/v2/notifications", get(dashboard::list_notifications))
        .route(
            "/api/v2/notifications/counts",
            get(dashboard::notification_counts),
        )
        .route(
            "/api/v2/notifications/:id/read",
            axum::routing::post(dashboard::mark_notification_read),
        )
        .route(
            "/api/v2/realtime/subscriptions",
            get(dashboard::list_realtime_subscriptions),
        )
        .route(
            ROUTE,
            get(dashboard::realtime_ws).layer(Extension(Arc::new(Hub::default()))),
        )
}
