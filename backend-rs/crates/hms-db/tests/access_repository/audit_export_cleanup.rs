use hms_db::{
    admin::{audit_exports::prune_expired_results, insert_audit_event, NewAuditEvent},
    facilities::facility_id_by_code,
    provision::{LIMITED_USER_ID, OWNER_USER_ID},
    test_support::TestDatabase,
    PgPool,
};
use hms_domain::deployment::DeploymentProfile;
use uuid::Uuid;

async fn insert_export(pool: &PgPool, facility: Uuid, actor: Uuid, minutes_ago: i32) -> Uuid {
    let request_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO audit_export_results
             (facility_id, actor_user_id, request_id, start_date, end_date,
              prepared_at, expires_at, events)
         SELECT $1, $2, $3, (prepared_at AT TIME ZONE 'UTC')::date,
                (prepared_at AT TIME ZONE 'UTC')::date, prepared_at,
                prepared_at + interval '15 minutes', '[]'::jsonb
         FROM (SELECT statement_timestamp() - make_interval(mins => $4) AS prepared_at) AS times",
    )
    .bind(facility)
    .bind(actor)
    .bind(request_id)
    .bind(minutes_ago)
    .execute(pool)
    .await
    .unwrap();
    insert_audit_event(
        pool,
        NewAuditEvent {
            facility_id: facility,
            actor_user_id: Some(actor),
            request_id: None,
            event_type: "admin.audit_export.prepared".to_owned(),
            resource_type: "audit_export".to_owned(),
            resource_id: Some(request_id),
            metadata: serde_json::json!({"event_count": 0}),
        },
    )
    .await
    .unwrap();
    request_id
}

async fn remaining_exports(pool: &PgPool) -> Vec<Uuid> {
    sqlx::query_scalar("SELECT request_id FROM audit_export_results ORDER BY expires_at")
        .fetch_all(pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn audit_export_cleanup_skips_locked_rows_and_preserves_active_exports_and_audit() {
    let (_database, pool) = TestDatabase::provisioned(DeploymentProfile::Hospital)
        .await
        .unwrap();
    let facility = facility_id_by_code(&pool, "HMS").await.unwrap().unwrap();
    let owner = Uuid::from_u128(OWNER_USER_ID);
    let peer = Uuid::from_u128(LIMITED_USER_ID);
    let locked_export = insert_export(&pool, facility, owner, 30).await;
    let first_expired = insert_export(&pool, facility, owner, 25).await;
    let second_expired = insert_export(&pool, facility, peer, 20).await;
    let active_export = insert_export(&pool, facility, peer, 5).await;

    let mut held = pool.begin().await.unwrap();
    sqlx::query(
        "SELECT 1 FROM audit_export_results
         WHERE facility_id=$1 AND actor_user_id=$2 AND request_id=$3 FOR UPDATE",
    )
    .bind(facility)
    .bind(owner)
    .bind(locked_export)
    .fetch_one(&mut *held)
    .await
    .unwrap();

    assert_eq!(prune_expired_results(&pool, 1).await.unwrap(), 1);
    assert_eq!(
        remaining_exports(&pool).await,
        [locked_export, second_expired, active_export]
    );
    held.rollback().await.unwrap();

    assert_eq!(prune_expired_results(&pool, 100).await.unwrap(), 2);
    assert_eq!(remaining_exports(&pool).await, [active_export]);
    assert_eq!(prune_expired_results(&pool, 100).await.unwrap(), 0);

    let evidence = sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM audit_events
         WHERE facility_id=$1 AND event_type='admin.audit_export.prepared'
           AND resource_id=ANY($2)",
    )
    .bind(facility)
    .bind(&[locked_export, first_expired, second_expired, active_export][..])
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(evidence, 4);
}
