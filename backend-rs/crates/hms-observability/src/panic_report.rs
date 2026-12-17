//! The default hook prints the payload, thread, location and possibly a
//! backtrace even for caught panics. None of those are safe diagnostics.
use std::io::{self, Write};
use std::panic;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Once;

static PANICS: AtomicU64 = AtomicU64::new(0);
const EVENT: &[u8] = b"{\"level\":\"ERROR\",\"event\":\"hms_process_panic\"}\n";

pub(super) fn install() {
    static INSTALL: Once = Once::new();
    INSTALL.call_once(|| {
        // Duplicate at startup so a panic on a Unix service thread never
        // needs the standard error lock. Failure to log must not panic.
        #[cfg(unix)]
        let sink = {
            use std::os::fd::AsFd;
            io::stderr()
                .as_fd()
                .try_clone_to_owned()
                .ok()
                .map(std::fs::File::from)
        };
        #[cfg(not(unix))]
        let sink = Some(io::stderr());

        // Bypass tracing, metric registries and previous hooks. A panic can
        // originate inside their locks or formatting callbacks.
        panic::set_hook(Box::new(move |_| {
            PANICS.fetch_add(1, Ordering::Relaxed);
            if let Some(mut writer) = sink.as_ref() {
                let _ = writer.write_all(EVENT);
            }
        }));
    });
}

pub(super) fn append_metrics(body: &mut String) {
    body.push_str("# HELP hms_process_panics_total Panics observed since process startup.\n");
    body.push_str("# TYPE hms_process_panics_total counter\n");
    body.push_str(&format!(
        "hms_process_panics_total {}\n",
        PANICS.load(Ordering::Relaxed)
    ));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;
    use std::process::Command;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn panic_reports_are_fixed_and_recovery_remains_possible() {
        const CHILD: &str = "HMS_PANIC_REPORT_TEST_CHILD";
        const PRIVATE: &str = "synthetic-private-marker";
        if env::var(CHILD).as_deref() == Ok("1") {
            crate::init_json_tracing("hms_api=info");
            crate::init_json_tracing("hms_worker=info");
            assert!(crate::prometheus_metrics().contains("\nhms_process_panics_total 0\n"));

            // The hook must still finish when another thread holds these
            // locks. Bound the wait before releasing them on regression.
            let metrics = crate::gauge_metrics().lock().unwrap();
            #[cfg(unix)]
            let stderr = io::stderr().lock();
            let (send, receive) = mpsc::channel();
            let worker = std::thread::Builder::new()
                .name(PRIVATE.into())
                .spawn(move || {
                    let _span = tracing::info_span!("test", field = PRIVATE).entered();
                    assert!(panic::catch_unwind(|| panic!("{PRIVATE}")).is_err());
                    assert!(panic::catch_unwind(|| panic::panic_any(vec![PRIVATE])).is_err());
                    send.send(()).unwrap();
                })
                .unwrap();
            let continued = receive.recv_timeout(Duration::from_secs(5));
            #[cfg(unix)]
            drop(stderr);
            drop(metrics);
            worker.join().unwrap();
            assert!(continued.is_ok());

            let report = crate::prometheus_metrics();
            assert!(report.contains("# TYPE hms_process_panics_total counter\n"));
            assert!(report.contains("\nhms_process_panics_total 2\n"));
            assert!(!report.contains(PRIVATE));
            return;
        }

        // Isolate process-wide tracing, the hook and the panic count from
        // the test runner. Never echo captured diagnostics on failure.
        let output = Command::new(env::current_exe().unwrap())
            .args([
                "--exact",
                "panic_report::tests::panic_reports_are_fixed_and_recovery_remains_possible",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env("RUST_BACKTRACE", "full")
            .env("RUST_LOG", "trace")
            .output()
            .unwrap();
        assert!(output.status.success());
        let expected = "{\"level\":\"ERROR\",\"event\":\"hms_process_panic\"}\n".repeat(2);
        assert!(output.stderr == expected.as_bytes());
        assert!(!String::from_utf8_lossy(&output.stdout).contains(PRIVATE));
    }
}
