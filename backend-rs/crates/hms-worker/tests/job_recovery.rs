//! Interrupt the actual worker at a blocked snapshot write. The only child
//! process and database touched here belong to this synthetic fixture.
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use hms_db::dashboard::{self, DASHBOARD_REFRESH_JOB_KIND, DASHBOARD_REFRESH_LEASE_SECONDS};
use hms_db::test_support::TestDatabase;
use hms_domain::deployment::DeploymentProfile;
use sqlx::postgres::PgListener;
use tokio::time::{sleep, timeout};

const DEADLINE: Duration = Duration::from_secs(15);
const POLL: Duration = Duration::from_millis(10);

struct Worker(Child);

impl Worker {
    fn start(db: &TestDatabase) -> Self {
        Self(
            Command::new(env!("CARGO_BIN_EXE_hms-worker"))
                .env_clear()
                .env("HMS_DATABASE_URL", db.database_url())
                .env("HMS_WORKER_DATABASE_MAX_CONNECTIONS", "1")
                .env("HMS_WORKER_METRICS_LISTEN_ADDR", "127.0.0.1:0")
                .env("HMS_WORKER_JOB_BATCH_SIZE", "1")
                .env("HMS_WORKER_POLL_INTERVAL_SECONDS", "3600")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("test worker starts"),
        )
    }

    fn check_alive(&mut self) {
        assert!(
            self.0
                .try_wait()
                .expect("child status is available")
                .is_none(),
            "test worker exited prematurely"
        );
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[tokio::test]
async fn killed_worker_leaves_one_recoverable_claim_and_restart_publishes_once() {
    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "worker interruption requires an isolated local database"
    );
    let profile = DeploymentProfile::Hospital;
    let (db, pool) = TestDatabase::provisioned(profile)
        .await
        .expect("local fixture provisions");
    let options = pool.connect_options();
    assert!(
        options.get_host() == "127.0.0.1"
            && options.get_port() == 5432
            && options
                .get_database()
                .is_some_and(|name| name.starts_with("hms_v2_test_")),
        "worker interruption requires a disposable loopback database"
    );
    let facility = hms_db::facilities::facility_id_by_code(&pool, "HMS")
        .await
        .expect("facility query succeeds")
        .expect("fixture facility exists");
    let initial = dashboard::refresh_dashboard_projection(&pool, facility, profile)
        .await
        .expect("initial snapshot persists");
    let mut events = PgListener::connect_with(&pool)
        .await
        .expect("listener opens");
    events
        .listen("hms_realtime_v2")
        .await
        .expect("listen for commits");
    events
        .listen("test_snapshot_barrier")
        .await
        .expect("listen for barrier");
    let mut blocker = pool.begin().await.expect("snapshot lock opens");
    let holder: i32 = sqlx::query_scalar(
        "SELECT pg_backend_pid() FROM dashboard_snapshots WHERE id = $1 FOR UPDATE",
    )
    .bind(initial.id)
    .fetch_one(&mut *blocker)
    .await
    .expect("snapshot row locks");
    assert!(
        dashboard::queue_dashboard_projection_refresh(&pool, facility, profile)
            .await
            .expect("refresh queues")
            .inserted
    );
    let mut worker = Worker::start(&db);
    let backend: i32 = timeout(DEADLINE, async {
        loop {
            worker.check_alive();
            let waiting = sqlx::query_scalar(
                "SELECT pid FROM pg_stat_activity
                 WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))",
            )
            .bind(holder)
            .fetch_optional(&pool)
            .await
            .expect("wait graph loads");
            if let Some(pid) = waiting {
                break pid;
            }
            sleep(POLL).await;
        }
    })
    .await
    .expect("worker reached the snapshot lock");

    // No graceful shutdown, no database session termination. Wait for the
    // disconnected writer to release its transaction before checking effects.
    worker.0.kill().expect("test worker is interrupted");
    assert!(!worker.0.wait().expect("worker is reaped").success());
    blocker.rollback().await.expect("snapshot lock releases");
    timeout(DEADLINE, async {
        while sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND pid = $1)",
        )
        .bind(backend)
        .fetch_one(&pool)
        .await
        .expect("backend liveness loads")
        {
            sleep(POLL).await;
        }
    })
    .await
    .expect("interrupted transaction closes");
    let job: sqlx::types::Uuid = sqlx::query_scalar(
        "SELECT j.id FROM jobs j, dashboard_snapshots s
         WHERE j.kind = $1 AND j.attempts = 1 AND j.status = 'running'
           AND j.locked_at IS NOT NULL AND j.locked_by IS NOT NULL
           AND s.id = $2 AND s.generated_at = $3",
    )
    .bind(DASHBOARD_REFRESH_JOB_KIND)
    .bind(initial.id)
    .bind(initial.generated_at)
    .fetch_one(&pool)
    .await
    .expect("claim persists but snapshot has not changed");
    assert!(
        dashboard::lock_next_dashboard_projection_refresh_job(&pool, "competing-worker")
            .await
            .expect("lease is checked")
            .is_none()
    );

    // Advance only this abandoned claim past its lease. Keep the production
    // timeout and worker startup path intact.
    let aged = sqlx::query(
        "UPDATE jobs SET locked_at = clock_timestamp() - make_interval(secs => $2)
         WHERE id = $1 AND status = 'running' AND attempts = 1",
    )
    .bind(job)
    .bind(DASHBOARD_REFRESH_LEASE_SECONDS as f64)
    .execute(&pool)
    .await
    .expect("lease expires");
    assert_eq!(aged.rows_affected(), 1);
    let started = Instant::now();
    let mut replacement = Worker::start(&db);
    timeout(DEADLINE, async {
        loop {
            replacement.check_alive();
            let completed: bool = sqlx::query_scalar(
                "SELECT j.status = 'completed' AND j.attempts = 2
                    AND j.locked_at IS NULL AND j.locked_by IS NULL AND j.last_error IS NULL
                    AND s.generated_at > $3
                 FROM jobs j, dashboard_snapshots s WHERE j.id = $1 AND s.id = $2",
            )
            .bind(job)
            .bind(initial.id)
            .bind(initial.generated_at)
            .fetch_one(&pool)
            .await
            .expect("recovery status loads");
            if completed {
                break;
            }
            sleep(POLL).await;
        }
    })
    .await
    .expect("restarted worker recovers on its first poll");
    let recovery_ms = started.elapsed().as_millis();
    drop(replacement);
    assert!(
        dashboard::lock_next_dashboard_projection_refresh_job(&pool, "competing-worker")
            .await
            .expect("completed job cannot be claimed")
            .is_none()
    );

    // PostgreSQL delivers committed notifications in commit order. Drain to
    // a sentinel instead of guessing when a duplicate might have arrived.
    sqlx::query("NOTIFY test_snapshot_barrier")
        .execute(&pool)
        .await
        .expect("barrier commits");
    let publications = timeout(DEADLINE, async {
        let mut count = 0;
        loop {
            let event = events.recv().await.expect("commit notification arrives");
            if event.channel() == "test_snapshot_barrier" {
                break count;
            }
            let payload: serde_json::Value = serde_json::from_str(event.payload())
                .expect("notification uses the realtime envelope");
            if payload["event_type"] == "dashboard.projection_freshness" {
                count += 1;
            }
        }
    })
    .await
    .expect("commit stream reaches barrier");
    assert_eq!(publications, 1);
    eprintln!("dashboard worker restart_to_completion_ms={recovery_ms} attempts=2 publications={publications}");
}
