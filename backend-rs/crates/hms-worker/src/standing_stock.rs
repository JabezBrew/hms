use std::time::Duration;

use hms_db::inventory::run_standing_stock_scheduler_tick;
use hms_db::PgPool;
use tracing::warn;

pub(super) async fn poll(pool: &PgPool, worker_id: &str, batch_size: usize) {
    match tokio::time::timeout(
        Duration::from_secs(10),
        run_standing_stock_scheduler_tick(pool, worker_id, batch_size),
    )
    .await
    {
        Ok(Ok(batch)) if batch.failed > 0 => {
            warn!(failed = batch.failed, "standing stock jobs failed")
        }
        Ok(Ok(_)) => {}
        Ok(Err(error)) => warn!(
            error_class = super::safe_error_class(&error),
            "standing stock poll failed"
        ),
        Err(_) => warn!("standing stock poll timed out"),
    }
}
