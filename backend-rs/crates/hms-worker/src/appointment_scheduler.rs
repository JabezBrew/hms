use std::time::Duration;

use hms_db::appointment_series::{
    run_appointment_scheduler_tick, AppointmentSchedulerServiceIdentity,
};
use hms_db::PgPool;
use tokio::time::MissedTickBehavior;
use tracing::warn;

pub(super) async fn run(
    pool: &PgPool,
    identity: Option<AppointmentSchedulerServiceIdentity>,
    batch: usize,
    poll_interval: Duration,
) {
    let Some(identity) = identity else {
        std::future::pending::<()>().await;
        return;
    };
    let mut interval = tokio::time::interval(poll_interval);
    interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        interval.tick().await;
        super::run_poll("appointment_scheduler", poll(pool, identity, batch)).await;
    }
}

async fn poll(pool: &PgPool, identity: AppointmentSchedulerServiceIdentity, batch: usize) {
    match tokio::time::timeout(
        Duration::from_secs(10),
        run_appointment_scheduler_tick(pool, identity.id(), batch),
    )
    .await
    {
        Ok(Ok(_)) => {}
        Ok(Err(error)) => warn!(
            error_class = super::safe_error_class(&error),
            "appointment scheduler poll failed"
        ),
        Err(_) => warn!("appointment scheduler poll timed out"),
    }
}
