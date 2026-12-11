//! Real shared entrypoint controls; trusted fixtures alone may use raw SQLx setup.
use std::{collections::BTreeMap, str::FromStr, time::Duration};

use hms_db::{migrate::MigrationAdmissionRejected, PgPool};
use sqlx::{
    migrate::Migrate,
    postgres::{PgConnectOptions, PgPoolOptions},
};

async fn state(pool: &PgPool) -> (String, BTreeMap<String, (i64, String)>) {
    // Catalog and data remain inside the isolated database. Only digests/counts
    // leave it; include history so even an ensure-history write is observable.
    let schema: String = sqlx::query_scalar(r#"
WITH facts(kind,value) AS (
 SELECT 'relation',jsonb_build_array(c.relname,c.relkind,c.relpersistence,c.reloptions)::text
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
 UNION ALL SELECT 'column',jsonb_build_array(c.relname,a.attname,a.attnum,a.atttypid,a.atttypmod,a.attnotnull,a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid))::text
 FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE n.nspname='public' AND a.attnum>0 AND NOT a.attisdropped
 UNION ALL SELECT 'constraint',jsonb_build_array(c.relname,k.conname,k.convalidated,pg_get_constraintdef(k.oid,true))::text FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
 UNION ALL SELECT 'trigger',jsonb_build_array(c.relname,t.tgname,t.tgenabled,pg_get_triggerdef(t.oid,true))::text FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
 UNION ALL SELECT 'index',pg_get_indexdef(i.indexrelid) FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
 UNION ALL SELECT 'function',pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prokind IN('f','p')
)
SELECT md5(COALESCE(string_agg(kind||value,'' ORDER BY kind,value),'')) FROM facts
"#).fetch_one(pool).await.unwrap();
    let tables: Vec<String> = sqlx::query_scalar("SELECT c.relname::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN('r','p') ORDER BY c.relname")
        .fetch_all(pool).await.unwrap();
    let mut rows = BTreeMap::new();
    for table in tables {
        let escaped = table.replace('"', "\"\"");
        let sql = format!("SELECT count(*)::bigint,md5(COALESCE(string_agg(md5(to_jsonb(r)::text),'' ORDER BY md5(to_jsonb(r)::text)),'')) FROM public.\"{escaped}\" r");
        rows.insert(table, sqlx::query_as(&sql).fetch_one(pool).await.unwrap());
    }
    (schema, rows)
}

async fn predecessor(pool: &PgPool) {
    super::historical(pool, 202611040034).await;
    assert_eq!(
        hms_db::schema_compatibility::committed_breaking_epoch(pool)
            .await
            .unwrap(),
        202611030033
    );
}

fn layout_rejected(result: anyhow::Result<()>) {
    let error = result.expect_err("invalid committed layout must refuse migration");
    assert_eq!(
        error.downcast_ref::<MigrationAdmissionRejected>(),
        Some(&MigrationAdmissionRejected::LayoutUnavailable),
        "an ownership timeout is not evidence that the live layout was checked"
    );
}

async fn migration_lock_is_available(pool: &PgPool) {
    let mut connection = pool.acquire().await.unwrap();
    connection.close_on_drop();
    tokio::time::timeout(Duration::from_secs(3), Migrate::lock(&mut *connection))
        .await
        .expect("failed/cancelled migration cannot retain ownership")
        .unwrap();
    Migrate::unlock(&mut *connection).await.unwrap();
}

#[tokio::test]
async fn hostile033_is_rejected_before034_history_schema_projection_or_data_writes() {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let pool = hms_db::connect(database.database_url()).await.unwrap();
    predecessor(&pool).await;
    sqlx::query("ALTER TABLE lab_tests DISABLE TRIGGER laboratory_test_definition")
        .execute(&pool)
        .await
        .unwrap();
    let before = state(&pool).await;
    let refused = hms_db::migrate::run(&pool).await;
    let after = state(&pool).await;
    sqlx::query("ALTER TABLE lab_tests ENABLE TRIGGER laboratory_test_definition")
        .execute(&pool)
        .await
        .unwrap();
    layout_rejected(refused);
    assert!(
        before == after,
        "all history/schema/data/projection fingerprints remain exact"
    );
    migration_lock_is_available(&pool).await;
    hms_db::migrate::run(&pool).await.unwrap();
    hms_db::schema_compatibility::require_runtime_schema(&pool)
        .await
        .unwrap();
    pool.close().await;
}

#[tokio::test]
async fn partial034_on_fresh_database_does_not_even_create_history() {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let pool = hms_db::connect(database.database_url()).await.unwrap();
    sqlx::raw_sql("CREATE FUNCTION laboratory_ordered_definition_valid(text,bigint,timestamptz,text,text,text,text,text) RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT true'")
        .execute(&pool).await.unwrap();
    let before = state(&pool).await;
    let refused = hms_db::migrate::run(&pool).await;
    let after = state(&pool).await;
    let history: bool =
        sqlx::query_scalar("SELECT to_regclass('public._sqlx_migrations') IS NOT NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
    sqlx::query("DROP FUNCTION laboratory_ordered_definition_valid(text,bigint,timestamptz,text,text,text,text,text)").execute(&pool).await.unwrap();
    layout_rejected(refused);
    assert!(
        !history && before == after,
        "admission precedes SQLx ensure-history and every migration"
    );
    migration_lock_is_available(&pool).await;
    hms_db::migrate::run(&pool).await.unwrap();
    hms_db::schema_compatibility::require_runtime_schema(&pool)
        .await
        .unwrap();
    pool.close().await;
}

#[tokio::test]
async fn coherent_fresh_and_every_supported_committed_epoch_can_upgrade() {
    for epoch in [
        0,
        202610170023,
        202610170024,
        202610170025,
        202610170026,
        202610170027,
        202610170028,
        202610180029,
        202610300030,
        202610310031,
        202611020032,
        202611030033,
        202611040034,
    ] {
        let database = hms_db::test_support::TestDatabase::create().unwrap();
        let pool = hms_db::connect(database.database_url()).await.unwrap();
        if epoch != 0 {
            super::historical(&pool, epoch + 1).await;
        }
        assert_eq!(
            hms_db::schema_compatibility::committed_breaking_epoch(&pool)
                .await
                .unwrap(),
            epoch
        );
        hms_db::migrate::run(&pool).await.unwrap();
        hms_db::schema_compatibility::require_runtime_schema(&pool)
            .await
            .unwrap();
        migration_lock_is_available(&pool).await;
        let writes: (i64,i64,i64) = sqlx::query_as("SELECT (SELECT count(*) FROM facilities),(SELECT count(*) FROM users),(SELECT count(*) FROM audit_events)").fetch_one(&pool).await.unwrap();
        assert_eq!(
            writes,
            (0, 0, 0),
            "migration alone never provisions a facility or seed"
        );
        pool.close().await;
    }
}

#[tokio::test]
async fn sqlx_checksum_failure_after_admission_still_closes_migration_ownership() {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let pool = hms_db::connect(database.database_url()).await.unwrap();
    predecessor(&pool).await;
    // An early nonbreaking checksum belongs to SQLx's existing history policy,
    // not a new layout/prefix rule in the read-only compatibility evaluator.
    let migration = hms_db::migrate::MIGRATOR
        .iter()
        .find(|m| m.version < 202610170023)
        .unwrap();
    sqlx::query("UPDATE _sqlx_migrations SET checksum=decode('00','hex') WHERE version=$1")
        .bind(migration.version)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        hms_db::schema_compatibility::committed_breaking_epoch(&pool)
            .await
            .unwrap(),
        202611030033
    );
    let before = state(&pool).await;
    let error = hms_db::migrate::run(&pool)
        .await
        .expect_err("SQLx retains checksum verification");
    assert!(
        matches!(error.downcast_ref::<sqlx::migrate::MigrateError>(), Some(sqlx::migrate::MigrateError::VersionMismatch(version)) if *version == migration.version)
    );
    assert!(
        before == state(&pool).await,
        "SQLx refusal leaves the admitted predecessor unchanged"
    );
    migration_lock_is_available(&pool).await;
    sqlx::query("UPDATE _sqlx_migrations SET checksum=$1 WHERE version=$2")
        .bind(migration.checksum.as_ref())
        .bind(migration.version)
        .execute(&pool)
        .await
        .unwrap();
    hms_db::migrate::run(&pool).await.unwrap();
    pool.close().await;
}

async fn named_pool(url: &str) -> PgPool {
    let options = PgConnectOptions::from_str(url)
        .unwrap()
        .application_name("hms_migration_admission_test");
    PgPoolOptions::new()
        .max_connections(1)
        .acquire_timeout(Duration::from_secs(5))
        .connect_with(options)
        .await
        .unwrap()
}

async fn observe_waiter(observer: &PgPool) {
    // Observe a real advisory-lock wait, not a sleep used as a scheduling proxy.
    tokio::time::timeout(Duration::from_millis(900), async {
        loop {
            let blocked: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid WHERE a.datname=current_database() AND a.application_name='hms_migration_admission_test' AND l.locktype='advisory' AND NOT l.granted AND a.wait_event_type='Lock' AND a.wait_event='advisory')")
                .fetch_one(observer).await.unwrap();
            if blocked { return; }
            tokio::task::yield_now().await;
        }
    }).await.expect("real migration ownership waiter must be observed before its bounded lock timeout");
}

struct OwnedMigrationTask(Option<tokio::task::JoinHandle<anyhow::Result<()>>>);
impl Drop for OwnedMigrationTask {
    fn drop(&mut self) {
        if let Some(task) = self.0.as_ref() {
            task.abort();
        }
    }
}
impl OwnedMigrationTask {
    fn start(pool: &PgPool) -> Self {
        let pool = pool.clone();
        Self(Some(tokio::spawn(async move {
            hms_db::migrate::run(&pool).await
        })))
    }
    async fn join(&mut self) -> Result<anyhow::Result<()>, tokio::task::JoinError> {
        let result = self.0.as_mut().unwrap().await;
        self.0.take();
        result
    }
    fn abort(&self) {
        self.0.as_ref().unwrap().abort();
    }
    fn start_probe(pool: &PgPool) -> Self {
        let pool = pool.clone();
        Self(Some(tokio::spawn(async move {
            hms_db::schema_compatibility::committed_breaking_epoch(&pool)
                .await
                .map(|_| ())
        })))
    }
}

#[tokio::test]
async fn migration_waiter_checks_layout_after_acquiring_the_same_session_lock() {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let observer = hms_db::connect(database.database_url()).await.unwrap();
    predecessor(&observer).await;
    let before = state(&observer).await;
    let mut blocker = observer.acquire().await.unwrap();
    blocker.close_on_drop();
    Migrate::lock(&mut *blocker).await.unwrap();
    let worker = named_pool(database.database_url()).await;
    let mut task = OwnedMigrationTask::start(&worker);
    observe_waiter(&observer).await;
    // A cooperating owner changes the predecessor while the new migrator waits.
    sqlx::query("ALTER TABLE lab_tests DISABLE TRIGGER laboratory_test_definition")
        .execute(&mut *blocker)
        .await
        .unwrap();
    Migrate::unlock(&mut *blocker).await.unwrap();
    let result = task.join().await.unwrap();
    sqlx::query("ALTER TABLE lab_tests ENABLE TRIGGER laboratory_test_definition")
        .execute(&observer)
        .await
        .unwrap();
    let after = state(&observer).await;
    layout_rejected(result);
    assert!(
        before == after,
        "no post-wait migration publication on the faulted predecessor"
    );
    migration_lock_is_available(&observer).await;
    drop(blocker);
    worker.close().await;
    observer.close().await;
}

#[tokio::test]
async fn cancelled_waiter_closes_its_session_instead_of_returning_it_to_the_pool() {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let observer = hms_db::connect(database.database_url()).await.unwrap();
    predecessor(&observer).await;
    let before = state(&observer).await;
    let mut blocker = observer.acquire().await.unwrap();
    blocker.close_on_drop();
    Migrate::lock(&mut *blocker).await.unwrap();
    let worker = named_pool(database.database_url()).await;
    let mut task = OwnedMigrationTask::start(&worker);
    observe_waiter(&observer).await;
    task.abort();
    assert!(task.join().await.unwrap_err().is_cancelled());
    Migrate::unlock(&mut *blocker).await.unwrap();
    // Verify the server-side session itself disappears while the caller's pool
    // remains alive, so a forgotten advisory lock cannot merely hide in idle.
    tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            let alive: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name='hms_migration_admission_test')").fetch_one(&observer).await.unwrap();
            if !alive { break; }
            tokio::task::yield_now().await;
        }
    }).await.expect("cancelled migration's dedicated session closes");
    migration_lock_is_available(&observer).await;
    assert!(
        before == state(&observer).await,
        "cancelled ownership wait publishes nothing"
    );
    drop(blocker);
    worker.close().await;
    observer.close().await;
}

#[derive(Clone, Copy)]
enum InheritedIsolation {
    RepeatableRead,
    Serializable,
}
impl InheritedIsolation {
    fn setting(self) -> &'static str {
        match self {
            Self::RepeatableRead => "SET SESSION default_transaction_isolation = 'repeatable read'",
            Self::Serializable => "SET SESSION default_transaction_isolation = 'serializable'",
        }
    }
    fn expected(self) -> &'static str {
        match self {
            Self::RepeatableRead => "repeatable read",
            Self::Serializable => "serializable",
        }
    }
}

async fn inherited_pool(url: &str, isolation: InheritedIsolation) -> PgPool {
    let options = PgConnectOptions::from_str(url)
        .unwrap()
        .application_name("hms_migration_admission_test");
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .acquire_timeout(Duration::from_secs(5))
        .after_connect(move |connection, _| {
            Box::pin(async move {
                // Actual connection default, established before the production
                // entrypoint starts a transaction. No global/database setting edit.
                sqlx::query(isolation.setting()).execute(connection).await?;
                Ok(())
            })
        })
        .connect_with(options)
        .await
        .unwrap();
    let actual: String = sqlx::query_scalar("SHOW default_transaction_isolation")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        actual,
        isolation.expected(),
        "fixture must really inherit the hostile snapshot default"
    );
    pool
}

async fn inherited_waiter_rechecks(isolation: Option<InheritedIsolation>, probe: bool) {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let observer = hms_db::connect(database.database_url()).await.unwrap();
    predecessor(&observer).await;
    let before = state(&observer).await;
    let mut blocker = observer.acquire().await.unwrap();
    blocker.close_on_drop();
    Migrate::lock(&mut *blocker).await.unwrap();
    let worker = match isolation {
        Some(value) => inherited_pool(database.database_url(), value).await,
        None => named_pool(database.database_url()).await,
    };
    let mut task = if probe {
        OwnedMigrationTask::start_probe(&worker)
    } else {
        OwnedMigrationTask::start(&worker)
    };
    observe_waiter(&observer).await;
    sqlx::query("ALTER TABLE lab_tests DISABLE TRIGGER laboratory_test_definition")
        .execute(&mut *blocker)
        .await
        .unwrap();
    Migrate::unlock(&mut *blocker).await.unwrap();
    let result = task.join().await.unwrap();
    sqlx::query("ALTER TABLE lab_tests ENABLE TRIGGER laboratory_test_definition")
        .execute(&observer)
        .await
        .unwrap();
    if probe {
        let error = result.expect_err("post-lock probe must reject the changed live layout");
        assert!(
            error.to_string() == "Database schema compatibility could not be confirmed.",
            "a lock timeout or serializable failure is not the layout witness"
        );
    } else {
        layout_rejected(result);
    }
    assert!(
        before == state(&observer).await,
        "neither stale admission nor probe may publish migration work"
    );
    migration_lock_is_available(&observer).await;
    drop(blocker);
    worker.close().await;
    observer.close().await;
}

#[tokio::test]
async fn migration_waiter_overrides_inherited_repeatable_read_snapshot() {
    inherited_waiter_rechecks(Some(InheritedIsolation::RepeatableRead), false).await;
}

#[tokio::test]
async fn migration_waiter_overrides_inherited_serializable_snapshot() {
    inherited_waiter_rechecks(Some(InheritedIsolation::Serializable), false).await;
}

#[tokio::test]
async fn public_probe_default_waiter_rechecks_after_ownership() {
    inherited_waiter_rechecks(None, true).await;
}

#[tokio::test]
async fn public_probe_overrides_inherited_repeatable_read_snapshot() {
    inherited_waiter_rechecks(Some(InheritedIsolation::RepeatableRead), true).await;
}

#[tokio::test]
async fn public_probe_overrides_inherited_serializable_snapshot() {
    inherited_waiter_rechecks(Some(InheritedIsolation::Serializable), true).await;
}

async fn observe_first034_alter(observer: &PgPool) -> i32 {
    tokio::time::timeout(Duration::from_secs(5),async {
        loop {
            let waiters:Vec<i32>=sqlx::query_scalar("SELECT DISTINCT a.pid FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid WHERE a.datname=current_database() AND a.application_name='hms_migration_admission_test' AND a.wait_event_type='Lock' AND a.wait_event='relation' AND l.locktype='relation' AND l.relation='public.lab_order_tests'::regclass AND l.mode='AccessExclusiveLock' AND NOT l.granted")
                .fetch_all(observer).await.unwrap();
            if waiters.len()==1 { return waiters[0]; }
            assert!(waiters.is_empty(),"only the exact owned migration may await this fixture relation");
            tokio::task::yield_now().await;
        }
    }).await.expect("first034 ALTER must reach its actual relation lock after admission COMMIT")
}

async fn competing_migration_lock_is_refused(observer: &PgPool, owner_pid: i32) {
    // Read SQLx's actual held key instead of reimplementing its private CRC.
    // This is a witness on our known direct Docker fixture, never a generic
    // hostname/PID/port heuristic proving a production route is session-affine.
    let keys:Vec<i64>=sqlx::query_scalar("SELECT (classid::bigint << 32) | objid::bigint FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND granted AND objsubid=1")
        .bind(owner_pid).fetch_all(observer).await.unwrap();
    assert!(
        keys.len() == 1,
        "the applying migration retains exactly its SQLx advisory ownership"
    );
    let mut competitor = observer.acquire().await.unwrap();
    competitor.close_on_drop();
    let available: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
        .bind(keys[0])
        .fetch_one(&mut *competitor)
        .await
        .unwrap();
    if available {
        sqlx::query("SELECT pg_advisory_unlock($1)")
            .bind(keys[0])
            .execute(&mut *competitor)
            .await
            .unwrap();
    }
    assert!(
        !available,
        "session migration ownership must survive preflight COMMIT into apply"
    );
}

async fn owned_session_disappears(observer: &PgPool, owner_pid: i32) {
    tokio::time::timeout(Duration::from_secs(8),async {
        loop {
            let alive:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid=$1 AND application_name='hms_migration_admission_test')")
                .bind(owner_pid).fetch_one(observer).await.unwrap();
            if !alive { break; }
            tokio::task::yield_now().await;
        }
    }).await.expect("cancelled owner backend must disappear while the external blocker remains held");
}

#[tokio::test]
async fn session_lock_survives_admission_commit_until_pending034_finishes() {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let observer = hms_db::connect(database.database_url()).await.unwrap();
    predecessor(&observer).await;
    let mut reader = observer.begin().await.unwrap();
    sqlx::query("LOCK TABLE lab_order_tests IN ACCESS SHARE MODE")
        .execute(&mut *reader)
        .await
        .unwrap();
    let worker = named_pool(database.database_url()).await;
    let mut task = OwnedMigrationTask::start(&worker);
    let owner = observe_first034_alter(&observer).await;
    competing_migration_lock_is_refused(&observer, owner).await;
    reader.rollback().await.unwrap();
    tokio::time::timeout(Duration::from_secs(15), task.join())
        .await
        .expect("released legitimate migration must complete")
        .unwrap()
        .unwrap();
    hms_db::schema_compatibility::require_runtime_schema(&observer)
        .await
        .unwrap();
    migration_lock_is_available(&observer).await;
    worker.close().await;
    observer.close().await;
}

#[tokio::test]
async fn cancelled_after_ownership_releases_backend_lock_without_unblocking_alter() {
    let database = hms_db::test_support::TestDatabase::create().unwrap();
    let observer = hms_db::connect(database.database_url()).await.unwrap();
    predecessor(&observer).await;
    let before = state(&observer).await;
    let mut reader = observer.begin().await.unwrap();
    sqlx::query("LOCK TABLE lab_order_tests IN ACCESS SHARE MODE")
        .execute(&mut *reader)
        .await
        .unwrap();
    let worker = named_pool(database.database_url()).await;
    let mut task = OwnedMigrationTask::start(&worker);
    let owner = observe_first034_alter(&observer).await;
    competing_migration_lock_is_refused(&observer, owner).await;
    task.abort();
    assert!(task.join().await.unwrap_err().is_cancelled());
    // Do not release the relation blocker to make cleanup appear successful.
    // Terminate/socket-close alone is not asserted to prove backend closure.
    owned_session_disappears(&observer, owner).await;
    migration_lock_is_available(&observer).await;
    assert!(
        before == state(&observer).await,
        "cancelled first034 ALTER publishes no schema/history/data changes"
    );
    reader.rollback().await.unwrap();
    worker.close().await;
    observer.close().await;
}
