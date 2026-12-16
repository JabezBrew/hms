use std::net::SocketAddr;
use std::time::Duration;

use anyhow::Context;
use hms_api::app::build_app;
use hms_api::config::Config;
use hms_api::state::AppState;
use tracing::info;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    hms_api::middleware::tracing::init_tracing();

    let config = Config::from_env()?;
    let listen_addr = config.listen_addr;
    let state = AppState::new(config)
        .await
        .context("failed to initialize application state")?;
    let served = serve(state.clone(), listen_addr).await;
    tokio::time::timeout(Duration::from_secs(10), state.close_pools())
        .await
        .context("database pool shutdown timed out")?;
    served
}

async fn serve(state: AppState, listen_addr: SocketAddr) -> anyhow::Result<()> {
    let app = build_app(state);
    let listener = tokio::net::TcpListener::bind(listen_addr).await?;
    let addr: SocketAddr = listener.local_addr()?;

    info!(%addr, "hms-api listening");
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .tcp_nodelay(true)
    .with_graceful_shutdown(shutdown_signal())
    .await?;

    Ok(())
}

async fn shutdown_signal() {
    #[cfg(unix)]
    if let Ok(mut terminate) =
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
    {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = terminate.recv() => {}
        }
        return;
    }
    let _ = tokio::signal::ctrl_c().await;
}
