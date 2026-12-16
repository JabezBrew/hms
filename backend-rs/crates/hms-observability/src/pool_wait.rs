//! SQLx emits a single event on successful pool checkout, including its
//! semaphore wait, socket validation and any connection setup. Time spent
//! running the caller's query is outside that interval.
use std::time::Duration;

use tracing::{
    field::{Field, Visit},
    Event, Level, Subscriber,
};
use tracing_subscriber::{
    filter::{filter_fn, FilterExt},
    fmt::MakeWriter,
    layer::{Context, SubscriberExt},
    EnvFilter, Layer, Registry,
};

const TARGET: &str = "sqlx::pool::acquire";

/// Can also be installed without a log sink in the isolated load-test process.
pub fn sqlx_pool_wait_layer() -> impl Layer<Registry> {
    Checkout.with_filter(
        filter_fn(|meta| {
            meta.is_event() && meta.target() == TARGET && meta.level() <= &Level::INFO
        })
        .with_max_level_hint(Level::INFO),
    )
}

pub(super) fn subscriber<W>(filter: EnvFilter, writer: W) -> impl Subscriber + Send + Sync
where
    W: for<'a> MakeWriter<'a> + Send + Sync + 'static,
{
    // The operator's log level neither disables measurements nor turns
    // successful checkout events into per-request JSON output.
    let logs = tracing_subscriber::fmt::layer()
        .json()
        .with_writer(writer)
        .with_current_span(false)
        .with_span_list(false)
        .with_filter(
            filter_fn(|meta| meta.target() != TARGET)
                .with_max_level_hint(Level::TRACE)
                .and(filter),
        );
    tracing_subscriber::registry()
        .with(sqlx_pool_wait_layer())
        .with(logs)
}

struct Checkout;

impl Layer<Registry> for Checkout {
    fn on_event(&self, event: &Event<'_>, _: Context<'_, Registry>) {
        let mut elapsed = Elapsed(None);
        event.record(&mut elapsed);
        if let Some(duration) = elapsed.0 {
            super::record_db_pool_wait(duration);
        }
    }
}

struct Elapsed(Option<Duration>);

impl Visit for Elapsed {
    fn record_f64(&mut self, field: &Field, value: f64) {
        // SQLx 0.8.6 spells this "aquired" on both the normal and slow path.
        if matches!(field.name(), "aquired_after_secs" | "acquired_after_secs") {
            self.0 = Duration::try_from_secs_f64(value).ok();
        }
    }

    fn record_debug(&mut self, _: &Field, _: &dyn std::fmt::Debug) {}
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::with_request_metrics_recorder;
    use std::sync::{Arc, Mutex};

    #[tokio::test]
    async fn checkout_is_request_local_even_with_logs_disabled() {
        let _guard =
            tracing::subscriber::set_default(subscriber(EnvFilter::new("off"), std::io::sink));
        tracing::info!(target: TARGET, aquired_after_secs = 0.5);
        let (inner, outer) = with_request_metrics_recorder(async {
            tracing::info!(target: TARGET, aquired_after_secs = 0.002);
            let (_, inner) = with_request_metrics_recorder(async {
                tracing::warn!(target: TARGET, aquired_after_secs = 2.5, slow_acquire_threshold_secs = 2.0);
                tracing::info!(target: TARGET, acquired_after_secs = 0.003);
            }).await;
            tracing::info!(target: TARGET, aquired_after_secs = -1.0);
            tracing::info!(target: TARGET, aquired_after_secs = f64::NAN);
            tracing::info!(target: TARGET, aquired_after_secs = "invalid");
            tracing::info!(target: TARGET, slow_acquire_threshold_secs = 0.1);
            tracing::info!(target: "sqlx::query", aquired_after_secs = 0.1);
            inner
        }).await;
        assert_eq!(outer.db_pool_wait_durations, [Duration::from_millis(2)]);
        assert_eq!(
            inner.db_pool_wait_durations,
            [Duration::from_millis(2500), Duration::from_millis(3)]
        );
        assert_eq!(outer.db_query_count, 0);
    }

    #[derive(Clone, Default)]
    struct Output(Arc<Mutex<Vec<u8>>>);

    impl std::io::Write for Output {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn checkout_fields_never_reach_the_json_writer() {
        let bytes = Output::default();
        let writer = bytes.clone();
        let subscriber = subscriber(EnvFilter::new("trace"), move || writer.clone());
        tracing::subscriber::with_default(subscriber, || {
            tracing::info!(target: TARGET, aquired_after_secs = 0.01, "synthetic sentinel");
            tracing::warn!(target: TARGET, aquired_after_secs = 2.1, "synthetic sentinel");
            tracing::info!(target: "hms_api", "ordinary event");
        });
        let output = String::from_utf8(bytes.0.lock().unwrap().clone()).unwrap();
        assert!(output.contains("ordinary event"));
        assert_eq!(output.lines().count(), 1);
        assert!(!output.contains("sentinel"));
    }
}
