use std::env;
use std::fs::OpenOptions;
use std::io::Write;
use std::net::IpAddr;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::Path;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, ensure, Context, Result};
use axum::extract::{DefaultBodyLimit, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use hms_api::cursor_list::{encode_cursor, page_response};
use hms_api::response::ListResponse;
use hms_db::laboratory::{self, LabCursor, LabOrderListFilters};
use hms_domain::laboratory::LabOrderListItem;
use hyper_util::{rt::TokioIo, service::TowerToHyperService};
use serde::{Deserialize, Serialize};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::PgPool;
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Orders {
    pub facility_id: Uuid,
    pub viewer_id: Uuid,
    pub limit: u8,
    pub cursor: Option<Cursor>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Cursor {
    pub occurred_at: DateTime<Utc>,
    pub id: Uuid,
}

impl From<LabCursor> for Cursor {
    fn from(c: LabCursor) -> Self {
        Self {
            occurred_at: c.occurred_at,
            id: c.id,
        }
    }
}

pub fn synthetic_database(dsn: &str) -> Result<PgConnectOptions> {
    let url = reqwest::Url::parse(dsn).map_err(|_| anyhow!("invalid synthetic database URL"))?;
    ensure!(
        matches!(url.scheme(), "postgres" | "postgresql")
            && url
                .query_pairs()
                .all(|(k, v)| k == "sslmode" && v == "disable")
            && url.fragment().is_none(),
        "expected a direct local PostgreSQL URL"
    );
    let options = PgConnectOptions::from_str(dsn)
        .map_err(|_| anyhow!("invalid local database configuration"))?;
    let suffix = options
        .get_database()
        .and_then(|name| name.strip_prefix("hms_v2_test_go_lab_"));
    ensure!(
        url.host_str().is_some()
            && options
                .get_host()
                .parse::<IpAddr>()
                .is_ok_and(|ip| ip.is_loopback())
            && options.get_socket().is_none()
            && suffix.is_some_and(
                |s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
            ),
        "trial requires an isolated local synthetic database"
    );
    Ok(options)
}

async fn read_pool(max_connections: u32) -> Result<PgPool> {
    let dsn = env::var("HMS_TRIAL_DSN").context("missing synthetic read-worker DSN")?;
    let options = synthetic_database(&dsn)?.options([
        ("default_transaction_read_only", "on"),
        ("statement_timeout", "8000"),
    ]);
    PgPoolOptions::new()
        .max_connections(max_connections)
        .acquire_timeout(Duration::from_secs(5))
        .connect_with(options)
        .await
        .map_err(|_| anyhow!("trial read pool could not connect"))
}

/// Run the real list builder on a single dedicated PostgreSQL session, then obtain its
/// bound statement text. Only placeholders and fixed SQL leave PostgreSQL.
pub async fn export_sql(directory: &Path) -> Result<()> {
    super::private_directory(directory)?;
    let pool = read_pool(1).await?;
    for (name, cursor, params) in [
        ("first.sql", None, 3_i32),
        (
            "next.sql",
            Some(LabCursor {
                occurred_at: Utc::now(),
                id: Uuid::nil(),
            }),
            5,
        ),
    ] {
        laboratory::list_orders(
            &pool,
            Uuid::nil(),
            cursor,
            2,
            LabOrderListFilters::default(),
        )
        .await
        .map_err(|_| anyhow!("Rust laboratory query capture failed"))?;
        let sql: Vec<String> = sqlx::query_scalar(
            "SELECT statement FROM pg_prepared_statements WHERE starts_with(statement, 'WITH verification_viewer AS (') AND cardinality(parameter_types)=$1",
        ).bind(params).fetch_all(&pool).await?;
        ensure!(
            sql.len() == 1,
            "expected a single viewer-aware laboratory statement; check source revision"
        );
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(directory.join(name))?;
        file.write_all(sql[0].as_bytes())?;
    }
    Ok(())
}

struct Reader {
    pool: PgPool,
    first: String,
    next: String,
}

async fn list(
    State(reader): State<Arc<Reader>>,
    Json(request): Json<Orders>,
) -> Result<Json<ListResponse<LabOrderListItem>>, StatusCode> {
    if !(1..=100).contains(&request.limit)
        || request.facility_id.is_nil()
        || request.viewer_id.is_nil()
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    let text = if request.cursor.is_some() {
        &reader.next
    } else {
        &reader.first
    };
    let mut query = sqlx::query(text)
        .bind(request.viewer_id)
        .bind(request.facility_id);
    if let Some(cursor) = request.cursor {
        query = query.bind(cursor.occurred_at).bind(cursor.id);
    }
    let rows = query
        .bind(i64::from(request.limit) + 1)
        .fetch_all(&reader.pool)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let items = rows
        .iter()
        .map(laboratory::trial_order_from_row)
        .collect::<Result<Vec<_>>>()
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(page_response(items, request.limit, |row| {
        encode_cursor(row.ordered_at, row.id)
    })))
}

pub async fn serve() -> Result<()> {
    let directory = std::path::PathBuf::from(
        env::var_os("HMS_TRIAL_SQL_DIR").context("missing SQL directory")?,
    );
    super::private_directory(&directory)?;
    let pool_size = env::var("HMS_LAB_TRIAL_POOL_SIZE")
        .unwrap_or_else(|_| "4".into())
        .parse()?;
    ensure!((1..=32).contains(&pool_size), "invalid trial pool size");
    let reader = Reader {
        first: std::fs::read_to_string(directory.join("first.sql"))?,
        next: std::fs::read_to_string(directory.join("next.sql"))?,
        pool: read_pool(pool_size).await?,
    };
    let app = Router::new()
        .route("/orders", post(list))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(Arc::new(reader));
    let path = super::socket_path()?;
    let listener = tokio::net::UnixListener::bind(&path)?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    loop {
        let (socket, _) = listener.accept().await?;
        let service = TowerToHyperService::new(app.clone());
        tokio::spawn(async move {
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(TokioIo::new(socket), service)
                .await;
        });
    }
}
