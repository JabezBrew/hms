//! Read-only, local k6 gate. Invoked explicitly by tests/load/scripts/ci-medium.sh.
//! Keep fixtures, logins and projection refreshes outside the measured interval.
#![cfg(unix)]

#[path = "support/medium_load.rs"]
mod medium_load;
mod support;

use axum::{
    extract::State,
    response::{IntoResponse, Response},
    Router,
};
use hms_observability::RequestMetricsSnapshot;
use std::{
    env, fs,
    net::SocketAddr,
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};
use support::*;
use tracing_subscriber::layer::SubscriberExt;

// The ephemeral listener exposes only the workload. In particular, it cannot
// serve metrics, authenticate new users, or perform workflow writes.
fn allowed(method: &Method, path: &str) -> bool {
    let Some(route) = path.strip_prefix("/api/v2/") else {
        return false;
    };
    if method == Method::POST {
        return route == "search/omni";
    }
    if method != Method::GET {
        return false;
    }
    if let Some(patient) = route.strip_prefix("patients/") {
        return patient.split_once('/').is_some_and(|(id, suffix)| {
            Uuid::parse_str(id).is_ok() && matches!(suffix, "chronicle" | "clinical/notes")
        });
    }
    matches!(
        route,
        "health/ready"
            | "auth/me"
            | "notifications/counts"
            | "patients"
            | "appointments"
            | "appointment-types"
            | "clinics"
            | "visits"
            | "triage"
            | "dashboards/snapshot"
            | "wards/board"
            | "nursing/tasks"
            | "nursing/alerts"
            | "nursing/vitals"
            | "laboratory/orders"
            | "laboratory/test-catalog"
            | "laboratory/specimens"
            | "laboratory/results"
            | "inventory/dashboard-summary"
            | "inventory/items"
            | "inventory/storage-locations"
            | "pharmacy/dispenses"
            | "billing/dashboard-summary"
            | "billing/invoices"
            | "billing/payments"
            | "billing/service-prices"
            | "nhis/claims"
            | "dashboards/admin-v2/capacity"
            | "staff/directory"
            | "admin/audit-events"
            | "system/deployment-capabilities"
    )
}

// Derive the expectation before dispatch. Retain only counts, never a URI.
fn expected_query_events(path: &str) -> Option<u64> {
    match path {
        "/api/v2/auth/me" => Some(1),
        "/api/v2/laboratory/test-catalog" => Some(7),
        "/api/v2/laboratory/orders"
        | "/api/v2/laboratory/results"
        | "/api/v2/laboratory/specimens" => Some(2),
        _ => None,
    }
}

fn check_protected_response(response: &Response, expected: Option<u64>, mismatches: &AtomicU64) {
    if response.status().is_success()
        && !response
            .extensions()
            .get::<RequestMetricsSnapshot>()
            .is_some_and(|metrics| {
                metrics.session_probe_count == 1
                    && expected.is_none_or(|count| metrics.db_query_count == count)
            })
    {
        mismatches.fetch_add(1, Ordering::Relaxed);
    }
}

async fn restricted(
    State((app, host, mismatches)): State<(TestApp, String, Arc<AtomicU64>)>,
    request: Request<Body>,
) -> Response {
    if request.headers().contains_key("origin")
        || request.headers().get("host").and_then(|h| h.to_str().ok()) != Some(host.as_str())
        || !allowed(request.method(), request.uri().path())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let protected = request.uri().path() != "/api/v2/health/ready";
    let expected = expected_query_events(request.uri().path());
    let response = app.oneshot(request).await.unwrap();
    if protected {
        check_protected_response(&response, expected, &mismatches);
    }
    response
}

async fn scrape(app: &TestApp, path: &Path) {
    let request = Request::get("/api/v2/metrics").body(Body::empty()).unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let text = to_bytes(response.into_body(), 32 << 20).await.unwrap();
    fs::write(path, text).unwrap();
}

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn command(program: &str, scratch: &Path) -> Command {
    let mut command = Command::new(program);
    command
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.."))
        .env_clear()
        .env("HOME", scratch)
        .env("PATH", env::var_os("PATH").expect("test tools on PATH"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

fn run(command: &mut Command, seconds: u64) -> i32 {
    let mut process = command.spawn().expect("load tool must be installed");
    let start = Instant::now();
    loop {
        if let Some(status) = process.try_wait().unwrap() {
            return status.code().unwrap_or(-1);
        }
        if start.elapsed() >= Duration::from_secs(seconds) {
            let _ = process.kill();
            let _ = process.wait();
            panic!("load tool timed out");
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires local test-rust.py template, k6, Node and a private output directory"]
async fn phase4_medium() {
    assert!(env::var_os("HMS_TEST_DATABASE_URL").is_none());
    assert!(env::var("HMS_TEST_HOSPITAL_TEMPLATE")
        .is_ok_and(|v| v.len() == 32 && v.bytes().all(|b| b.is_ascii_hexdigit())));
    assert!(env::var("HMS_PERF_SEED_SCALE").is_ok_and(|v| v == "medium"));
    let out = PathBuf::from(env::var_os("HMS_LOAD_MEDIUM_DIR").expect("private output directory"))
        .canonicalize()
        .unwrap();
    assert_eq!(
        fs::metadata(&out).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert!(fs::read_dir(&out).unwrap().next().is_none());
    let scratch = Scratch(out.join(format!(".raw-{}", Uuid::new_v4())));
    fs::DirBuilder::new()
        .mode(0o700)
        .create(&scratch.0)
        .unwrap();

    // Enable the production metric on all server threads, with no log sink.
    tracing::subscriber::set_global_default(
        tracing_subscriber::registry().with(hms_observability::sqlx_pool_wait_layer()),
    )
    .expect("exclusive load process must install SQLx checkout telemetry");
    let (config, db) = hospital_app_database();
    assert!(!config.provision_baseline && !config.auto_migrate);
    let app = app_with_config(config, db).await;
    // Detect SQLx changes to the event contract before measuring any traffic.
    let pool = app.db_pool().await;
    let (checkout, measured) =
        hms_observability::with_request_metrics_recorder(pool.acquire()).await;
    drop(checkout.expect("fixture checkout must succeed"));
    assert_eq!(measured.db_pool_wait_count(), 1);
    assert_eq!(measured.db_query_count, 0);
    let credentials = medium_load::seed(&app).await;
    let counts = medium_load::seed_counts(&app).await;
    let seed = out.join("seed.json");
    fs::write(&seed, serde_json::to_vec(&counts).unwrap()).unwrap();

    // The budget explicitly measures warm auth/me. The earliest ordinary
    // login can predate the end of all seven password/factor flows by more
    // than one cache TTL. Warm every actor once, with the real HTTP guard.
    for (_, token) in &credentials {
        let request = Request::get("/api/v2/auth/me")
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .header("X-Facility-Code", "HMS")
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.clone().oneshot(request).await.unwrap().status(),
            StatusCode::OK
        );
    }

    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let host = socket.local_addr().unwrap().to_string();
    let base = format!("http://{host}");
    let mismatches = Arc::new(AtomicU64::new(0));
    let proxy =
        Router::new()
            .fallback(restricted)
            .with_state((app.clone(), host, mismatches.clone()));
    let server = tokio::spawn(async move {
        axum::serve(
            socket,
            proxy.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .tcp_nodelay(true)
        .await
        .unwrap();
    });
    let before = scratch.0.join("before.prom");
    let after = scratch.0.join("after.prom");
    let summary = scratch.0.join("summary.json");
    let mut k6 = command("k6", &scratch.0);
    k6.envs(credentials)
        .env("HMS_LOAD_BASE_URL", base)
        .env("HMS_LOAD_FACILITY_CODE", "HMS")
        .env("HMS_LOAD_PROFILE", "medium-ci")
        .env("HMS_LOAD_DATA_SCALE", "medium")
        .env("HMS_LOAD_ENABLE_WRITES", "false")
        .env("HMS_LOAD_INCLUDE_OPD_RUSH", "false")
        .args([
            "run",
            "--quiet",
            "--no-usage-report",
            "--address=",
            "--summary-export",
        ])
        .arg(&summary)
        .arg("tests/load/k6-rust-v2-realistic.js");
    scrape(&app, &before).await;
    let k6_status = tokio::task::spawn_blocking(move || run(&mut k6, 390))
        .await
        .unwrap();
    server.abort();
    let _ = server.await;
    scrape(&app, &after).await;
    assert!(summary.is_file(), "missing k6 summary, exit {k6_status}");

    let mismatches = mismatches.load(Ordering::Relaxed);
    let aggregate = out.join("aggregate.json");
    let reporter_status = run(
        command("node", &scratch.0)
            .args([
                "tests/load/scripts/report-rust-v2-performance.mjs",
                "--summary",
            ])
            .arg(&summary)
            .arg("--metrics-before")
            .arg(before)
            .arg("--metrics-after")
            .arg(after)
            .arg("--medium-seed-json")
            .arg(seed)
            .args(["--medium-profile", "medium-ci"])
            .args([
                "--query-contract",
                "medium-ci-v2",
                "--request-query-mismatches",
            ])
            .arg(mismatches.to_string())
            .arg("--k6-exit")
            .arg(k6_status.to_string())
            .arg("--json-out")
            .arg(out.join("report.json"))
            .arg("--aggregate-out")
            .arg(&aggregate),
        30,
    );
    drop(scratch);
    let result: Value =
        serde_json::from_slice(&fs::read(aggregate).expect("missing medium aggregate")).unwrap();
    if result["status"] != "pass" {
        eprintln!("medium-ci failed. k6 exit {k6_status}, reporter exit {reporter_status}, {} failed checks, {} verified roles, {} failed budgets, {} incomplete checks",
            result["observed_summary"]["checks_failed"].as_u64().unwrap_or_default(),
            result["role_accounts_verified"].as_u64().unwrap_or_default(),
            result["failures"].as_array().map_or(0, Vec::len),
            result["incomplete"].as_array().map_or(0, Vec::len),
        );
    }
    assert_eq!(k6_status, 0, "k6 thresholds or workload failed");
    assert_eq!(mismatches, 0, "per-response query evidence did not match");
    assert_eq!(reporter_status, 0, "medium reporter rejected the run");
    assert!(result["status"] == "pass", "medium aggregate did not pass");
    assert!(result["query_contract"] == "medium-ci-v2");
    assert!(result["medium_queries"]["single_session_probe_requests"] == 3797);
    assert!(result["medium_queries"]["version_queries"] == 3797);
    assert!(result["medium_queries"]["request_query_mismatches"] == 0);
    assert!(result["historical_queries"]["status"] == "fail");
}

#[test]
fn workload_rejects_non_read_routes() {
    assert!(allowed(&Method::POST, "/api/v2/search/omni"));
    assert!(allowed(&Method::GET, "/api/v2/dashboards/snapshot"));
    assert!(!allowed(&Method::GET, "/api/v2/metrics"));
    assert!(!allowed(&Method::POST, "/api/v2/auth/login"));
    assert!(!allowed(&Method::POST, "/api/v2/patients"));
    assert!(!allowed(&Method::GET, "/api/v2/patients/invalid/chronicle"));
    assert!(!allowed(&Method::DELETE, "/api/v2/appointments"));
}

#[test]
fn request_counts_cannot_cancel_out_across_responses() {
    let mismatches = AtomicU64::new(0);
    let mut response = StatusCode::OK.into_response();
    check_protected_response(&response, None, &mismatches);
    assert_eq!(mismatches.load(Ordering::Relaxed), 1);
    for (path, queries) in [
        ("/api/v2/auth/me", 1),
        ("/api/v2/laboratory/test-catalog", 7),
        ("/api/v2/laboratory/orders", 2),
        ("/api/v2/laboratory/specimens", 2),
        ("/api/v2/laboratory/results", 2),
    ] {
        let expected = expected_query_events(path);
        let start = mismatches.load(Ordering::Relaxed);
        for (probes, events) in [
            (1, queries),
            (1, queries - 1),
            (1, queries + 1),
            (0, queries),
            (2, queries),
        ] {
            let mut metrics = RequestMetricsSnapshot::default();
            metrics.session_probe_count = probes;
            metrics.db_query_count = events;
            response.extensions_mut().insert(metrics);
            check_protected_response(&response, expected, &mismatches);
        }
        assert_eq!(mismatches.load(Ordering::Relaxed), start + 4);
    }
    let other = expected_query_events("/api/v2/patients");
    assert!(other.is_none());
    let start = mismatches.load(Ordering::Relaxed);
    response
        .extensions_mut()
        .insert(RequestMetricsSnapshot::default());
    check_protected_response(&response, other, &mismatches);
    assert_eq!(mismatches.load(Ordering::Relaxed), start + 1);
}
