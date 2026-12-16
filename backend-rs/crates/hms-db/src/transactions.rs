use anyhow::Context;
use sqlx::{Postgres, Transaction};

use crate::PgPool;

pub async fn begin(pool: &PgPool) -> anyhow::Result<Transaction<'_, Postgres>> {
    Ok(pool.begin().await?)
}

/// A failed COMMIT exchange may have lost its acknowledgement after publication.
#[derive(Debug)]
pub struct CommitUnconfirmed;

impl std::fmt::Display for CommitUnconfirmed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Transaction commit could not be confirmed.")
    }
}

pub(crate) async fn commit(tx: Transaction<'_, Postgres>) -> anyhow::Result<()> {
    tx.commit().await.context(CommitUnconfirmed)
}
