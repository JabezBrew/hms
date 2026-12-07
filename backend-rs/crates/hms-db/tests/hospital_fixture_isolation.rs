use hms_db::test_support::{TestDatabase, TestDb};

async fn has_probe(pool: &hms_db::PgPool) -> anyhow::Result<bool> {
    Ok(
        sqlx::query_scalar("SELECT to_regclass('public.hms_fixture_isolation_probe') IS NOT NULL")
            .fetch_one(pool)
            .await?,
    )
}

#[tokio::test]
async fn hospital_fixtures_isolate_writes_and_raw_databases_start_empty() -> anyhow::Result<()> {
    anyhow::ensure!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "isolation verification requires independent local databases"
    );
    let (first, sibling) = tokio::try_join!(TestDb::hospital(), TestDb::hospital())?;
    sqlx::query("CREATE TABLE public.hms_fixture_isolation_probe (id integer PRIMARY KEY)")
        .execute(first.pool())
        .await?;
    assert!(has_probe(first.pool()).await?);
    assert!(!has_probe(sibling.pool()).await?);

    let later = TestDb::hospital().await?;
    assert!(!has_probe(later.pool()).await?);
    let seed_time = |db: &TestDb| {
        sqlx::query_scalar::<_, chrono::DateTime<chrono::Utc>>(
            "SELECT created_at FROM users WHERE id=$1",
        )
        .bind(db.owner_user_id())
    };
    let first_seed = seed_time(&first).fetch_one(first.pool()).await?;
    let later_seed = seed_time(&later).fetch_one(later.pool()).await?;
    if let Ok(run_id) = std::env::var("HMS_TEST_HOSPITAL_TEMPLATE") {
        assert_eq!(first_seed, later_seed);
        let template =
            hms_db::test_support::hospital_template_name(uuid::Uuid::parse_str(&run_id)?);
        let frozen: bool =
            sqlx::query_scalar("SELECT NOT datallowconn FROM pg_database WHERE datname=$1")
                .bind(template)
                .fetch_one(first.pool())
                .await?;
        assert!(frozen);
    }

    let empty = TestDatabase::create()?;
    let pool = hms_db::connect(empty.database_url()).await?;
    let fresh: bool = sqlx::query_scalar(
        "SELECT to_regclass('public._sqlx_migrations') IS NULL AND to_regclass('public.users') IS NULL",
    )
    .fetch_one(&pool)
    .await?;
    assert!(fresh);
    Ok(())
}
