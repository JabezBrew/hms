//! Local-only comparison using the production HMS ingress and a private read worker.
mod worker;

use std::env;
use std::net::SocketAddr;
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{anyhow, ensure, Context, Result};
use axum::extract::{Extension, Query, State};
use axum::http::header::CONTENT_TYPE;
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use hms_api::config::Config;
use hms_api::error::ApiError;
use hms_api::extractors::RequestContext;
use hms_api::handlers::{auth, health, laboratory};
use hms_api::middleware::{network, request_id, telemetry};
use hms_api::services::laboratory::prepare_trial_order_page;
use hms_api::state::AppState;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SupportedQuery {
    cursor: Option<String>,
    limit: Option<u8>,
}

fn private_directory(path: &Path) -> Result<()> {
    let metadata = std::fs::symlink_metadata(path)?;
    let uid = std::process::Command::new("/usr/bin/id")
        .arg("-u")
        .output()?;
    ensure!(
        uid.status.success(),
        "could not establish trial directory owner"
    );
    let uid: u32 = std::str::from_utf8(&uid.stdout)?.trim().parse()?;
    ensure!(
        path.is_absolute()
            && metadata.is_dir()
            && metadata.uid() == uid
            && metadata.permissions().mode() & 0o777 == 0o700,
        "trial needs an absolute, owner-private directory"
    );
    Ok(())
}

fn socket_path() -> Result<PathBuf> {
    let path = PathBuf::from(env::var_os("HMS_LAB_TRIAL_SOCKET").context("missing worker socket")?);
    private_directory(path.parent().context("missing socket directory")?)?;
    Ok(path)
}

fn worker_failure() -> ApiError {
    ApiError::conflict(
        "lab_order_list_failed",
        "Laboratory orders could not be loaded.",
    )
}

async fn forwarded_list(
    State(state): State<AppState>,
    RequestContext(context): RequestContext,
    Query(query): Query<SupportedQuery>,
    Extension(client): Extension<reqwest::Client>,
) -> Result<Response, ApiError> {
    let facility_id = state.facility_id();
    let (cursor, limit) =
        prepare_trial_order_page(&context, facility_id, query.cursor, query.limit)?;
    let body = worker::Orders {
        facility_id,
        viewer_id: context.user_id,
        limit,
        cursor: cursor.map(Into::into),
    };
    let mut reply = client
        .post("http://localhost/orders")
        .json(&body)
        .send()
        .await
        .map_err(|_| worker_failure())?;
    if reply.status() != reqwest::StatusCode::OK {
        return Err(worker_failure());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(|_| worker_failure())? {
        if chunk.len() > (8 * 1024 * 1024 - bytes.len()) {
            return Err(worker_failure());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(([(CONTENT_TYPE, "application/json")], bytes).into_response())
}

async fn api(use_worker: bool) -> Result<()> {
    let mut config = Config::from_env().map_err(|_| anyhow!("invalid HMS trial configuration"))?;
    worker::synthetic_database(&config.database_url)?;
    ensure!(
        config.listen_addr.ip().is_loopback(),
        "trial listener must use loopback"
    );
    // Fixture provisioning belongs to the runner, independently of the measured arm.
    config.auto_migrate = false;
    config.provision_baseline = false;
    config.search_index_rebuild_on_start = false;
    config.redis_addr = None;
    let address = config.listen_addr;
    let state = AppState::new(config)
        .await
        .map_err(|_| anyhow!("trial application startup failed"))?;
    let orders = if use_worker {
        let path = socket_path()?;
        ensure!(
            std::fs::symlink_metadata(&path)?.file_type().is_socket(),
            "expected a worker socket"
        );
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .unix_socket(path)
            .timeout(Duration::from_secs(10))
            .build()?;
        get(forwarded_list).layer(Extension(client))
    } else {
        get(laboratory::list_orders)
    };
    let app = Router::new()
        .route("/api/v2/laboratory/orders", orders)
        .route("/api/v2/auth/login", post(auth::login))
        .route("/api/v2/health/ready", get(health::ready))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            network::layer,
        ))
        .route_layer(middleware::from_fn(telemetry::layer))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            request_id::layer,
        ))
        .with_state(state);
    let listener = tokio::net::TcpListener::bind(address).await?;
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await?;
    Ok(())
}

#[tokio::main(worker_threads = 2)]
async fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    match args.as_slice() {
        [mode] if mode == "rust" => api(false).await,
        [mode] if mode == "gateway" => api(true).await,
        [mode] if mode == "worker" => worker::serve().await,
        [mode, directory] if mode == "export-sql" => worker::export_sql(Path::new(directory)).await,
        _ => anyhow::bail!("expected rust, gateway, worker, or export-sql DIRECTORY"),
    }
}
