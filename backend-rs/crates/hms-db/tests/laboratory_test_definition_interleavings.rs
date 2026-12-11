//! V2 repository interleavings. AUTHORED/UNCOMPILED/UNRUN; no timing-only oracle.
#[path = "laboratory_test_definitions/support.rs"]
mod support;
use hms_db::{
    laboratory::{self, NewLabOrder},
    laboratory_catalog::{test_definitions as definitions, LabCatalogError},
};
use hms_domain::{laboratory::LabPriority, laboratory_test_definitions::*};
use serde_json::{json, Value};
use std::time::Duration;
use support::F;
use uuid::Uuid;

fn order(f: &F, id: Uuid) -> NewLabOrder {
    NewLabOrder {
        id,
        facility_id: f.db.facility_id(),
        patient_id: f.patient,
        encounter_id: None,
        visit_id: None,
        test_ids: vec![f.test],
        panel_ids: vec![],
        priority: LabPriority::Routine,
        actor_user_id: f.db.owner_user_id(),
    }
}
fn correction(f: &F) -> LaboratoryTestDefinitionReviewedInput {
    LaboratoryTestDefinitionReviewedInput::Correct {subject_id:f.test,input:serde_json::from_value(json!({"client_request_id":Uuid::new_v4(),"expected_version":"1","changes":{"name":"Synthetic corrected35","result_unit":"new-unit"},"reason":"Synthetic interleaving review"})).unwrap()}
}
async fn binding(pool: &hms_db::PgPool, order: Uuid, test: Uuid) -> Value {
    sqlx::query_scalar("SELECT to_jsonb(b) FROM lab_order_tests b WHERE order_id=$1 AND test_id=$2")
        .bind(order)
        .bind(test)
        .fetch_one(pool)
        .await
        .unwrap()
}
async fn observed_order_insert(pool: &hms_db::PgPool, blocker: i32) -> bool {
    tokio::time::timeout(Duration::from_millis(500),async {
        loop {
            let observed:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND $1=ANY(pg_blocking_pids(pid)) AND query LIKE '%INSERT INTO lab_orders%')").bind(blocker).fetch_one(pool).await.unwrap();
            if observed {return true;}
            tokio::task::yield_now().await;
        }
    }).await.unwrap_or(false)
}
#[tokio::test]
async fn retained_real_order_source_refuses_correction_then_keeps_original_binding_exact() {
    let f = F::new().await;
    let pool = f.db.pool();
    let input = correction(&f);
    let mut held = pool.begin().await.unwrap();
    let blocker: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut *held)
        .await
        .unwrap();
    sqlx::query("LOCK TABLE lab_orders IN ACCESS EXCLUSIVE MODE")
        .execute(&mut *held)
        .await
        .unwrap();
    let id = Uuid::new_v4();
    let clinical = order(&f, id);
    let (created, (observed, refusal)) =
        tokio::join!(laboratory::create_order(pool, clinical), async {
            let observed = observed_order_insert(pool, blocker).await;
            let refusal = definitions::command(pool, f.actor.clone(), input.clone()).await;
            held.rollback().await.unwrap();
            (observed, refusal)
        });
    assert!(
        observed,
        "the real producer must reach INSERT after complete retained source selection"
    );
    let error = refusal.unwrap_err();
    assert_eq!(
        error.downcast_ref::<LabCatalogError>(),
        Some(&LabCatalogError::Busy)
    );
    assert!(created.is_ok());
    let before = binding(pool, id, f.test).await;
    let corrected = definitions::command(pool, f.actor.clone(), input)
        .await
        .unwrap();
    assert_eq!(corrected.revision.after.version, "2");
    assert_eq!(
        binding(pool, id, f.test).await,
        before,
        "correcting current source must not rewrite the earlier captured observation"
    );
    let next = Uuid::new_v4();
    laboratory::create_order(pool, order(&f, next))
        .await
        .unwrap();
    let after = binding(pool, next, f.test).await;
    assert_eq!(after["definition_name"], corrected.revision.after.name);
    assert_eq!(after["definition_catalog_version"], 2);
}

#[tokio::test]
async fn held_real_correction_refuses_order_and_native_source_writers_until_commit() {
    let f = F::new().await;
    let pool = f.db.pool();
    sqlx::raw_sql("CREATE FUNCTION lab35_test_correct_fence() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN PERFORM pg_advisory_xact_lock(290035,3);RETURN NEW;END$$;CREATE TRIGGER lab35_test_correct_fence AFTER INSERT ON laboratory_test_definition_commands FOR EACH ROW EXECUTE FUNCTION lab35_test_correct_fence();").execute(pool).await.unwrap();
    let mut held = pool.begin().await.unwrap();
    sqlx::query("SELECT pg_advisory_xact_lock(290035,3)")
        .execute(&mut *held)
        .await
        .unwrap();
    let input = correction(&f);
    let rejected_order = Uuid::new_v4();
    let (corrected, (observed, order_refusal, native_refusals)) = tokio::join!(
        definitions::command(pool, f.actor.clone(), input),
        async {
            let observed=tokio::time::timeout(Duration::from_millis(500),async {
                loop {
                    let found:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND classid=290035::oid AND objid=3::oid AND objsubid=2 AND NOT granted)").fetch_one(pool).await.unwrap();
                    if found {return true;}tokio::task::yield_now().await;
                }
            }).await.unwrap_or(false);
            let order_refusal = laboratory::create_order(pool, order(&f, rejected_order)).await;
            let mut native_refusals = Vec::new();
            for statement in [
                "WITH p AS(SELECT clock_timestamp() at) UPDATE lab_tests SET is_active=false,version=version+1,updated_at=p.at,catalog_changed_at=p.at FROM p WHERE id=$1",
                "WITH p AS(SELECT clock_timestamp() at) UPDATE lab_tests SET name='Concurrent native source',version=version+1,updated_at=p.at,catalog_changed_at=p.at FROM p WHERE id=$1"] {
                let mut tx=pool.begin().await.unwrap();sqlx::query("SET LOCAL lock_timeout='25ms'").execute(&mut *tx).await.unwrap();
                let attempt=sqlx::query(statement).bind(f.test).execute(&mut *tx).await;
                native_refusals.push(attempt.as_ref().err().and_then(|e|e.as_database_error()).and_then(|e|e.code()).as_deref()==Some("55P03"));tx.rollback().await.unwrap();
            }
            held.rollback().await.unwrap();
            (observed, order_refusal, native_refusals)
        }
    );
    assert!(observed);
    assert_eq!(native_refusals, vec![true, true]);
    let error = order_refusal.unwrap_err();
    assert_eq!(
        error.downcast_ref::<LabCatalogError>(),
        Some(&LabCatalogError::Busy)
    );
    let missing: i64 = sqlx::query_scalar("SELECT count(*) FROM lab_orders WHERE id=$1")
        .bind(rejected_order)
        .fetch_one(pool)
        .await
        .unwrap();
    assert_eq!(
        missing, 0,
        "unavailable source selection cannot leave a partial clinical order"
    );
    let corrected = corrected.unwrap();
    assert_eq!(corrected.revision.after.version, "2");
    assert!(corrected.revision.after.is_active);
    laboratory::create_order(pool, order(&f, rejected_order))
        .await
        .unwrap();
    let captured = binding(pool, rejected_order, f.test).await;
    assert_eq!(captured["definition_name"], corrected.revision.after.name);
    assert_eq!(captured["definition_result_unit"], "new-unit");
    assert_eq!(captured["definition_catalog_version"], 2);
}
