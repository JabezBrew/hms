use crate::governed;
use chrono::{Duration, NaiveDate, Utc};
use hms_db::{inventory::*, test_support::TestDb};
use hms_domain::{inventory::StandingOrderStatus, inventory_standing::*};
use uuid::Uuid;

struct Fixture {
    db: TestDb,
    item: Uuid,
    unit: String,
    requesting: Uuid,
    fulfilling: Uuid,
}
impl Fixture {
    async fn new() -> Self {
        Self::with_historical_source(false).await
    }
    async fn with_historical_source(historical: bool) -> Self {
        let db = if historical {
            TestDb::with_profile_and_migrator(
                hms_domain::deployment::DeploymentProfile::Hospital,
                &governed::before030(),
            )
            .await
            .unwrap()
        } else {
            TestDb::hospital().await.unwrap()
        };
        let (item,unit):(Uuid,String)=sqlx::query_as("SELECT id,unit FROM inventory_items WHERE facility_id=$1 AND is_active AND NOT controlled ORDER BY id LIMIT 1").bind(db.facility_id()).fetch_one(db.pool()).await.unwrap();
        let locations:Vec<Uuid>=sqlx::query_scalar("SELECT id FROM storage_locations WHERE facility_id=$1 AND is_active ORDER BY id LIMIT 2").bind(db.facility_id()).fetch_all(db.pool()).await.unwrap();
        assert_eq!(locations.len(), 2);
        Self {
            db,
            item,
            unit,
            requesting: locations[0],
            fulfilling: locations[1],
        }
    }
    fn actor(&self) -> TemplateActor {
        TemplateActor {
            facility_id: self.db.facility_id(),
            user_id: self.db.owner_user_id(),
            request_id: Some("standing-template-test".into()),
        }
    }
    fn data(&self) -> CreateStandingTemplateRequest {
        CreateStandingTemplateRequest {
            name: "Synthetic weekly supplies".into(),
            requesting_location_id: self.requesting,
            fulfilling_location_id: self.fulfilling,
            frequency: TemplateFrequency::Weekly,
            next_run_on: Utc::now().date_naive() - Duration::days(14),
            monthly_day: None,
            notes: Some("Synthetic stock note".into()),
            items: vec![StandingTemplateItemInput {
                item_id: self.item,
                quantity: 4,
                expected_unit: self.unit.clone(),
            }],
        }
    }
    async fn create(&self) -> StandingTemplateDetail {
        create_standing_template(self.db.pool(), self.actor(), self.data())
            .await
            .unwrap()
    }
    fn run(&self, template: &StandingTemplateDetail) -> GenerateStandingTemplateRequest {
        GenerateStandingTemplateRequest {
            scheduled_for: template.summary.next_run_on,
            expected_version: template.summary.version,
        }
    }
}
fn conflict<T: std::fmt::Debug>(result: anyhow::Result<T>, expected: StandingTemplateError) {
    assert_eq!(
        result.unwrap_err().downcast_ref::<StandingTemplateError>(),
        Some(&expected)
    );
}

#[tokio::test]
async fn standing_scheduler_generates_one_reviewable_draft_and_manual_replay_matches() {
    let f = Fixture::new().await;
    let due = f.create().await;
    let paused = f.create().await;
    change_standing_template_status(
        f.db.pool(),
        f.actor(),
        paused.summary.id,
        StandingTemplateStatusRequest {
            expected_version: paused.summary.version,
            status: StandingOrderStatus::Paused,
        },
    )
    .await
    .unwrap()
    .unwrap();
    let mut future = f.data();
    future.next_run_on = Utc::now().date_naive() + Duration::days(2);
    create_standing_template(f.db.pool(), f.actor(), future)
        .await
        .unwrap();
    let movements = || {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM stock_movements WHERE facility_id=$1")
            .bind(f.db.facility_id())
            .fetch_one(f.db.pool())
    };
    let before = movements().await.unwrap();

    let (first, second) = tokio::join!(
        run_standing_stock_scheduler_tick(f.db.pool(), "same-worker-name", 4),
        run_standing_stock_scheduler_tick(f.db.pool(), "same-worker-name", 4),
    );
    let (first, second) = (first.unwrap(), second.unwrap());
    assert_eq!(first.queued + second.queued, 1);
    assert_eq!(first.processed + second.processed, 1);
    assert_eq!(first.failed + second.failed, 0);

    let saved = generate_standing_template_run(f.db.pool(), f.actor(), due.summary.id, f.run(&due))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        saved.status,
        hms_domain::inventory::RequisitionStatus::Requested
    );
    assert_eq!(saved.template_version, 1);
    assert_eq!(saved.scheduled_for, due.summary.next_run_on);
    assert_eq!(saved.items[0].quantity_requested, 4);
    assert_eq!(saved.items[0].unit, f.unit);
    assert!(saved.approved_at.is_none());
    assert_eq!(movements().await.unwrap(), before);

    let evidence: (i64, bool, bool, bool) = sqlx::query_as(
        r#"
        SELECT count(*) OVER (), r.generated_by_user_id IS NULL, q.created_by_user_id IS NULL,
               a.actor_user_id IS NULL AND a.metadata->>'system_actor' = 'standing_stock_scheduler'
        FROM inventory_standing_order_runs r
        JOIN stock_requisitions q ON q.id=r.requisition_id AND q.facility_id=r.facility_id
        JOIN audit_events a ON a.facility_id=r.facility_id AND a.resource_id=r.template_id
            AND a.event_type='inventory.standing_template.request_generated'
        WHERE r.facility_id=$1"#,
    )
    .bind(f.db.facility_id())
    .fetch_one(f.db.pool())
    .await
    .unwrap();
    assert_eq!(evidence, (1, true, true, true));
    assert_eq!(
        run_standing_stock_scheduler_tick(f.db.pool(), "worker-again", 4)
            .await
            .unwrap()
            .processed,
        0
    );
}

async fn queue_expired_standing_job(
    f: &Fixture,
    template: &StandingTemplateDetail,
    facility: Uuid,
) -> Uuid {
    let id = Uuid::new_v4();
    sqlx::query(r#"INSERT INTO jobs (id,kind,payload,status,attempts,locked_at,locked_by,available_at)
        VALUES ($1,'standing_stock_requisition',$2,'running',1,now()-interval '3 minutes','old-lease',now()-interval '1 minute')"#)
        .bind(id)
        .bind(serde_json::json!({ "facility_id": facility, "template_id": template.summary.id,
            "version": template.summary.version, "scheduled_for": template.summary.next_run_on }))
        .execute(f.db.pool()).await.unwrap();
    id
}

#[tokio::test]
async fn standing_scheduler_reclaims_abandoned_jobs_without_publishing_a_superseded_version() {
    let f = Fixture::new().await;
    let original = f.create().await;
    let stale_job = queue_expired_standing_job(&f, &original, f.db.facility_id()).await;
    let mut reviewed = f.data();
    reviewed.items[0].quantity = 7;
    let current = update_standing_template(
        f.db.pool(),
        f.actor(),
        original.summary.id,
        UpdateStandingTemplateRequest {
            expected_version: original.summary.version,
            template: reviewed,
        },
    )
    .await
    .unwrap()
    .unwrap();

    let batch = run_standing_stock_scheduler_tick(f.db.pool(), "recovery-worker", 2)
        .await
        .unwrap();
    assert_eq!((batch.queued, batch.processed, batch.failed), (1, 2, 0));
    let stale: (String, i32, Option<String>) =
        sqlx::query_as("SELECT status,attempts,locked_by FROM jobs WHERE id=$1")
            .bind(stale_job)
            .fetch_one(f.db.pool())
            .await
            .unwrap();
    assert_eq!(stale, ("completed".to_string(), 2, None));
    let saved =
        generate_standing_template_run(f.db.pool(), f.actor(), current.summary.id, f.run(&current))
            .await
            .unwrap()
            .unwrap();
    assert_eq!(saved.template_version, current.summary.version);
    assert_eq!(saved.items[0].quantity_requested, 7);
}

#[tokio::test]
async fn standing_scheduler_does_not_resolve_a_template_in_another_facility() {
    let f = Fixture::new().await;
    let local = f.create().await;
    let foreign_facility = Uuid::new_v4();
    sqlx::query(
        r#"
        INSERT INTO facilities(id,code,name,deployment_profile)
        SELECT $1, 'SYNTH-FOREIGN-STOCK', 'Synthetic foreign stock', deployment_profile
        FROM facilities WHERE id=$2"#,
    )
    .bind(foreign_facility)
    .bind(f.db.facility_id())
    .execute(f.db.pool())
    .await
    .unwrap();
    let wrong_scope = queue_expired_standing_job(&f, &local, foreign_facility).await;

    let first = run_standing_stock_scheduler_tick(f.db.pool(), "worker", 1)
        .await
        .unwrap();
    assert_eq!((first.queued, first.processed, first.failed), (1, 1, 0));
    let status: String = sqlx::query_scalar("SELECT status FROM jobs WHERE id=$1")
        .bind(wrong_scope)
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    assert_eq!(status, "completed");
    let runs: Vec<Uuid> =
        sqlx::query_scalar("SELECT facility_id FROM inventory_standing_order_runs")
            .fetch_all(f.db.pool())
            .await
            .unwrap();
    assert!(runs.is_empty());

    let second = run_standing_stock_scheduler_tick(f.db.pool(), "worker", 1)
        .await
        .unwrap();
    assert_eq!((second.queued, second.processed, second.failed), (0, 1, 0));
    let runs: Vec<Uuid> =
        sqlx::query_scalar("SELECT facility_id FROM inventory_standing_order_runs")
            .fetch_all(f.db.pool())
            .await
            .unwrap();
    assert_eq!(runs, vec![f.db.facility_id()]);
}

#[tokio::test]
async fn disabled_inventory_rejects_template_edits_and_ineligible_retry_updates() {
    let f = Fixture::new().await;
    let due = f.create().await.summary.id;
    let paused = f.create().await.summary.id;
    let future = f.create().await.summary.id;
    let cooling = f.create().await.summary.id;
    sqlx::query("UPDATE inventory_standing_order_templates SET status='paused' WHERE id=$1")
        .bind(paused)
        .execute(f.db.pool())
        .await
        .unwrap();
    sqlx::query(
        "UPDATE inventory_standing_order_templates SET next_run_on=current_date+7 WHERE id=$1",
    )
    .bind(future)
    .execute(f.db.pool())
    .await
    .unwrap();
    sqlx::query("UPDATE inventory_standing_order_templates SET automatic_retry_at=now()+interval '20 minutes' WHERE id=$1")
        .bind(cooling)
        .execute(f.db.pool())
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO facility_feature_entitlements(facility_id,feature_key,enabled)
         VALUES($1,'inventory',false)
         ON CONFLICT (facility_id,feature_key) DO UPDATE SET enabled=false",
    )
    .bind(f.db.facility_id())
    .execute(f.db.pool())
    .await
    .unwrap();

    // A retry must never carry a template edit, extend a cooldown or defer future work.
    for (id, edit_notes, hours) in [
        (due, true, 1),
        (due, false, 2),
        (paused, false, 1),
        (future, false, 1),
        (cooling, false, 1),
    ] {
        let error = sqlx::query(
            "UPDATE inventory_standing_order_templates
             SET automatic_retry_at=now()+make_interval(hours => $3),
                 notes=CASE WHEN $2 THEN NULL ELSE notes END
             WHERE id=$1",
        )
        .bind(id)
        .bind(edit_notes)
        .bind(hours)
        .execute(f.db.pool())
        .await
        .unwrap_err();
        let db = error.as_database_error().unwrap();
        assert_eq!(db.code().as_deref(), Some("23514"));
        assert_eq!(db.constraint(), Some("hms_service_unavailable"));
    }
}

#[tokio::test]
async fn standing_scheduler_respects_facility_entitlement_and_reuses_the_retry_job() {
    let f = Fixture::new().await;
    let due = f.create().await;
    sqlx::query("INSERT INTO facility_feature_entitlements(facility_id,feature_key,enabled) VALUES($1,'inventory',false) ON CONFLICT (facility_id, feature_key) DO UPDATE SET enabled=false")
        .bind(f.db.facility_id()).execute(f.db.pool()).await.unwrap();
    let first = run_standing_stock_scheduler_tick(f.db.pool(), "worker", 1)
        .await
        .unwrap();
    assert_eq!((first.queued, first.failed), (1, 1));
    let job: (Uuid, String, Option<String>) = sqlx::query_as(
        "SELECT id,status,last_error FROM jobs WHERE kind='standing_stock_requisition'",
    )
    .fetch_one(f.db.pool())
    .await
    .unwrap();
    assert_eq!(job.1, "failed");
    assert_eq!(
        job.2.as_deref(),
        Some("standing_stock_inventory_unavailable")
    );
    let still_due = get_standing_template(f.db.pool(), f.db.facility_id(), due.summary.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(still_due.summary.next_run_on, due.summary.next_run_on);
    assert!(still_due.summary.last_requisition_id.is_none());
    assert_eq!(
        run_standing_stock_scheduler_tick(f.db.pool(), "worker", 1)
            .await
            .unwrap()
            .queued,
        0
    );

    sqlx::query("UPDATE facility_feature_entitlements SET enabled=true WHERE facility_id=$1 AND feature_key='inventory'")
        .bind(f.db.facility_id()).execute(f.db.pool()).await.unwrap();
    sqlx::query("UPDATE inventory_standing_order_templates SET automatic_retry_at=now()-interval '1 second' WHERE id=$1")
        .bind(due.summary.id).execute(f.db.pool()).await.unwrap();
    let later = run_standing_stock_scheduler_tick(f.db.pool(), "worker", 1)
        .await
        .unwrap();
    assert_eq!((later.queued, later.processed, later.failed), (1, 1, 0));
    let jobs: Vec<(Uuid, String)> =
        sqlx::query_as("SELECT id,status FROM jobs WHERE kind='standing_stock_requisition'")
            .fetch_all(f.db.pool())
            .await
            .unwrap();
    assert_eq!(jobs, vec![(job.0, "completed".into())]);
}

#[tokio::test]
async fn standing_scheduler_rolls_back_all_generated_evidence_if_its_claim_expires() {
    let f = Fixture::new().await;
    let due = f.create().await;
    sqlx::raw_sql(
        r#"
        CREATE FUNCTION synthetic_expire_standing_claim() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF NEW.event_type = 'inventory.standing_template.request_generated' THEN
                UPDATE jobs SET available_at=clock_timestamp()-interval '1 second'
                WHERE kind='standing_stock_requisition' AND status='running';
            END IF;
            RETURN NEW;
        END;
        $$;
        CREATE TRIGGER synthetic_expire_standing_claim AFTER INSERT ON audit_events
        FOR EACH ROW EXECUTE FUNCTION synthetic_expire_standing_claim();
    "#,
    )
    .execute(f.db.pool())
    .await
    .unwrap();

    let batch = run_standing_stock_scheduler_tick(f.db.pool(), "expired-worker", 1)
        .await
        .unwrap();
    assert_eq!((batch.queued, batch.processed, batch.failed), (1, 1, 0));
    let counts: (i64, i64, i64, i64) = sqlx::query_as(r#"
        SELECT (SELECT count(*) FROM inventory_standing_order_runs),
               (SELECT count(*) FROM stock_requisitions WHERE source_type='standing_order_template'),
               (SELECT count(*) FROM stock_requisition_items),
               (SELECT count(*) FROM audit_events WHERE event_type='inventory.standing_template.request_generated')
    "#).fetch_one(f.db.pool()).await.unwrap();
    assert_eq!(counts, (0, 0, 0, 0));
    let unchanged = get_standing_template(f.db.pool(), f.db.facility_id(), due.summary.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(unchanged.summary.next_run_on, due.summary.next_run_on);

    sqlx::raw_sql(
        r#"
        DROP TRIGGER synthetic_expire_standing_claim ON audit_events;
        UPDATE jobs SET available_at=clock_timestamp()-interval '1 second'
        WHERE kind='standing_stock_requisition' AND status='running';
    "#,
    )
    .execute(f.db.pool())
    .await
    .unwrap();
    let recovered = run_standing_stock_scheduler_tick(f.db.pool(), "recovery-worker", 1)
        .await
        .unwrap();
    assert_eq!(
        (recovered.queued, recovered.processed, recovered.failed),
        (0, 1, 0)
    );
    let result: (String, i32) =
        sqlx::query_as("SELECT status,attempts FROM jobs WHERE kind='standing_stock_requisition'")
            .fetch_one(f.db.pool())
            .await
            .unwrap();
    assert_eq!(result, ("completed".into(), 2));
}

#[test]
fn standing_schedule_preserves_month_anchor_and_skips_missed_backlog_without_a_loop() {
    let date = |v: &str| NaiveDate::parse_from_str(v, "%Y-%m-%d").unwrap();
    assert_eq!(
        next_standing_occurrence(
            date("2026-01-31"),
            TemplateFrequency::Monthly,
            Some(31),
            date("2026-01-31")
        ),
        Some(date("2026-02-28"))
    );
    assert_eq!(
        next_standing_occurrence(
            date("2026-02-28"),
            TemplateFrequency::Monthly,
            Some(31),
            date("2026-02-28")
        ),
        Some(date("2026-03-31"))
    );
    assert_eq!(
        next_standing_occurrence(
            date("2024-01-31"),
            TemplateFrequency::Monthly,
            Some(31),
            date("2024-02-27")
        ),
        Some(date("2024-02-29"))
    );
    assert_eq!(
        next_standing_occurrence(
            date("2020-01-06"),
            TemplateFrequency::Biweekly,
            None,
            date("2026-10-15")
        ),
        Some(date("2026-10-19"))
    );
    assert_eq!(
        next_standing_occurrence(
            date("2020-01-01"),
            TemplateFrequency::Daily,
            None,
            date("2026-10-15")
        ),
        Some(date("2026-10-16"))
    );
}

#[tokio::test]
async fn concurrent_due_runs_save_real_lines_once_and_replay_without_rewriting_schedule_or_audit() {
    let f = Fixture::new().await;
    let template = f.create().await;
    let (left, right) = tokio::join!(
        generate_standing_template_run(
            f.db.pool(),
            f.actor(),
            template.summary.id,
            f.run(&template)
        ),
        generate_standing_template_run(
            f.db.pool(),
            f.actor(),
            template.summary.id,
            f.run(&template)
        )
    );
    let left = left.unwrap().unwrap();
    let right = right.unwrap().unwrap();
    assert_eq!(left.id, right.id);
    assert_eq!(left.items.len(), 1);
    assert_eq!(left.items[0].quantity_requested, 4);
    assert_eq!(left.items[0].quantity_issued, 0);
    assert_eq!(left.source_template_id, template.summary.id);
    assert_eq!(left.template_version, 1);
    let updated = get_standing_template(f.db.pool(), f.db.facility_id(), template.summary.id)
        .await
        .unwrap()
        .unwrap();
    assert!(updated.summary.next_run_on > Utc::now().date_naive());
    assert_eq!(updated.summary.last_requisition_id, Some(left.id));
    let audits:i64=sqlx::query_scalar("SELECT count(*) FROM audit_events WHERE event_type='inventory.standing_template.request_generated'").fetch_one(f.db.pool()).await.unwrap();
    assert_eq!(audits, 1);
    let requests: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM stock_requisitions WHERE source_type='standing_order_template'",
    )
    .fetch_one(f.db.pool())
    .await
    .unwrap();
    assert_eq!(requests, 1);
    // Config edits do not rewrite an existing request snapshot or permit another
    // generation for the already recorded occurrence.
    let mut config = f.data();
    config.items[0].quantity = 9;
    config.next_run_on = updated.summary.next_run_on;
    update_standing_template(
        f.db.pool(),
        f.actor(),
        template.summary.id,
        UpdateStandingTemplateRequest {
            expected_version: 1,
            template: config,
        },
    )
    .await
    .unwrap()
    .unwrap();
    let replay = generate_standing_template_run(
        f.db.pool(),
        f.actor(),
        template.summary.id,
        f.run(&template),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(replay.id, left.id);
    assert_eq!(replay.items[0].quantity_requested, 4);
    assert_eq!(replay.template_version, 1);
    let summary = get_requisition(f.db.pool(), f.db.facility_id(), left.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(summary.line_count, 1);
    assert_eq!(
        summary.source_type.as_deref(),
        Some("standing_order_template")
    );
    conflict(
        update_standing_template(
            f.db.pool(),
            f.actor(),
            template.summary.id,
            UpdateStandingTemplateRequest {
                expected_version: 2,
                template: f.data(),
            },
        )
        .await,
        StandingTemplateError::OccurrenceChanged,
    );
}

#[tokio::test]
async fn fulfilled_manual_supply_cannot_repeat_stock_movements() {
    let f = Fixture::new().await;
    create_batch(
        f.db.pool(),
        NewStockBatch {
            authorization: None,
            expected_unit: f.unit.clone(),
            id: Uuid::new_v4(),
            facility_id: f.db.facility_id(),
            item_id: f.item,
            location_id: f.fulfilling,
            batch_number: "SYNTHETIC-ONCE".into(),
            expires_on: None,
            quantity_received: 10,
            actor_user_id: f.db.owner_user_id(),
        },
    )
    .await
    .unwrap();
    let request = create_requisition(
        f.db.pool(),
        NewStockRequisition {
            id: Uuid::new_v4(),
            facility_id: f.db.facility_id(),
            requesting_location_id: f.requesting,
            actor_user_id: f.db.owner_user_id(),
        },
    )
    .await
    .unwrap();
    let lines = || {
        vec![SupplyDispenseLine {
            item_id: f.item,
            location_id: f.fulfilling,
            quantity: 4,
        }]
    };
    dispense_supply_request(
        f.db.pool(),
        f.db.facility_id(),
        request.id,
        lines(),
        f.db.owner_user_id(),
    )
    .await
    .unwrap();
    assert!(dispense_supply_request(
        f.db.pool(),
        f.db.facility_id(),
        request.id,
        lines(),
        f.db.owner_user_id()
    )
    .await
    .is_err());
    let remaining: i64 = sqlx::query_scalar(
        "SELECT quantity_on_hand FROM stock_batches WHERE batch_number='SYNTHETIC-ONCE'",
    )
    .fetch_one(f.db.pool())
    .await
    .unwrap();
    assert_eq!(remaining, 6);
    let issues: i64 =
        sqlx::query_scalar("SELECT count(*) FROM supply_request_dispenses WHERE requisition_id=$1")
            .bind(request.id)
            .fetch_one(f.db.pool())
            .await
            .unwrap();
    assert_eq!(issues, 1);
}

#[tokio::test]
async fn templates_validate_references_units_and_empty_or_duplicate_lines_before_any_write() {
    let f = Fixture::with_historical_source(true).await;
    let mut empty = f.data();
    empty.items.clear();
    conflict(
        create_standing_template(f.db.pool(), f.actor(), empty).await,
        StandingTemplateError::InvalidInput,
    );
    let mut duplicate = f.data();
    duplicate.items.push(StandingTemplateItemInput {
        item_id: f.item,
        quantity: 1,
        expected_unit: f.unit.clone(),
    });
    conflict(
        create_standing_template(f.db.pool(), f.actor(), duplicate).await,
        StandingTemplateError::InvalidInput,
    );
    let mut zero = f.data();
    zero.items[0].quantity = 0;
    conflict(
        create_standing_template(f.db.pool(), f.actor(), zero).await,
        StandingTemplateError::InvalidInput,
    );
    let mut foreign = f.data();
    foreign.requesting_location_id = Uuid::new_v4();
    conflict(
        create_standing_template(f.db.pool(), f.actor(), foreign).await,
        StandingTemplateError::ReferencesUnavailable,
    );
    let mut unit = f.data();
    unit.items[0].expected_unit = "wrong unit".into();
    conflict(
        create_standing_template(f.db.pool(), f.actor(), unit).await,
        StandingTemplateError::UnitChanged,
    );
    sqlx::query("UPDATE inventory_items SET controlled=TRUE WHERE id=$1")
        .bind(f.item)
        .execute(f.db.pool())
        .await
        .unwrap();
    hms_db::migrate::run(f.db.pool()).await.unwrap();
    conflict(
        create_standing_template(f.db.pool(), f.actor(), f.data()).await,
        StandingTemplateError::ReferencesUnavailable,
    );
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM inventory_standing_order_templates")
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[tokio::test]
async fn a_catalog_unit_change_requires_explicit_template_review_before_generation() {
    let f = Fixture::with_historical_source(true).await;
    let template = f.create().await;
    sqlx::query("UPDATE inventory_items SET unit='box' WHERE id=$1")
        .bind(f.item)
        .execute(f.db.pool())
        .await
        .unwrap();
    hms_db::migrate::run(f.db.pool()).await.unwrap();
    let current = get_standing_template(f.db.pool(), f.db.facility_id(), template.summary.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(current.items[0].unit, f.unit);
    assert_eq!(current.items[0].current_unit, "box");
    assert!(current.items[0].requires_unit_review);
    conflict(
        generate_standing_template_run(
            f.db.pool(),
            f.actor(),
            template.summary.id,
            f.run(&template),
        )
        .await,
        StandingTemplateError::UnitChanged,
    );
    conflict(
        update_standing_template(
            f.db.pool(),
            f.actor(),
            template.summary.id,
            UpdateStandingTemplateRequest {
                expected_version: 1,
                template: f.data(),
            },
        )
        .await,
        StandingTemplateError::UnitChanged,
    );
    let mut config = f.data();
    config.items[0].expected_unit = "box".into();
    config.items[0].quantity = 1;
    let reviewed = update_standing_template(
        f.db.pool(),
        f.actor(),
        template.summary.id,
        UpdateStandingTemplateRequest {
            expected_version: 1,
            template: config,
        },
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(reviewed.summary.version, 2);
    assert_eq!(reviewed.items[0].unit, "box");
    assert!(!reviewed.items[0].requires_unit_review);
    let request = generate_standing_template_run(
        f.db.pool(),
        f.actor(),
        template.summary.id,
        f.run(&reviewed),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(request.items[0].unit, "box");
    assert_eq!(request.items[0].quantity_requested, 1);
}

#[tokio::test]
async fn pausing_and_cancelling_remain_possible_after_references_deactivate_and_terminal_is_safe() {
    let f = Fixture::with_historical_source(true).await;
    let template = f.create().await;
    sqlx::query("UPDATE inventory_items SET is_active=FALSE WHERE id=$1")
        .bind(f.item)
        .execute(f.db.pool())
        .await
        .unwrap();
    hms_db::migrate::run(f.db.pool()).await.unwrap();
    let paused = change_standing_template_status(
        f.db.pool(),
        f.actor(),
        template.summary.id,
        StandingTemplateStatusRequest {
            expected_version: 1,
            status: StandingOrderStatus::Paused,
        },
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(paused.summary.status, StandingOrderStatus::Paused);
    conflict(
        change_standing_template_status(
            f.db.pool(),
            f.actor(),
            template.summary.id,
            StandingTemplateStatusRequest {
                expected_version: 2,
                status: StandingOrderStatus::Active,
            },
        )
        .await,
        StandingTemplateError::ReferencesUnavailable,
    );
    let cancelled = change_standing_template_status(
        f.db.pool(),
        f.actor(),
        template.summary.id,
        StandingTemplateStatusRequest {
            expected_version: 2,
            status: StandingOrderStatus::Cancelled,
        },
    )
    .await
    .unwrap()
    .unwrap();
    conflict(
        change_standing_template_status(
            f.db.pool(),
            f.actor(),
            template.summary.id,
            StandingTemplateStatusRequest {
                expected_version: cancelled.summary.version,
                status: StandingOrderStatus::Active,
            },
        )
        .await,
        StandingTemplateError::Terminal,
    );
    conflict(
        generate_standing_template_run(
            f.db.pool(),
            f.actor(),
            template.summary.id,
            f.run(&cancelled),
        )
        .await,
        StandingTemplateError::Terminal,
    );
}

#[tokio::test]
async fn generation_checks_version_occurrence_future_dates_and_facility_before_persistence() {
    let f = Fixture::new().await;
    let template = f.create().await;
    conflict(
        generate_standing_template_run(
            f.db.pool(),
            f.actor(),
            template.summary.id,
            GenerateStandingTemplateRequest {
                expected_version: 2,
                scheduled_for: template.summary.next_run_on,
            },
        )
        .await,
        StandingTemplateError::VersionConflict,
    );
    conflict(
        generate_standing_template_run(
            f.db.pool(),
            f.actor(),
            template.summary.id,
            GenerateStandingTemplateRequest {
                expected_version: 1,
                scheduled_for: Utc::now().date_naive(),
            },
        )
        .await,
        StandingTemplateError::OccurrenceChanged,
    );
    let mut future = f.data();
    future.next_run_on = Utc::now().date_naive() + Duration::days(1);
    let future = create_standing_template(f.db.pool(), f.actor(), future)
        .await
        .unwrap();
    conflict(
        generate_standing_template_run(f.db.pool(), f.actor(), future.summary.id, f.run(&future))
            .await,
        StandingTemplateError::NotDue,
    );
    let mut foreign = f.actor();
    foreign.facility_id = Uuid::new_v4();
    assert!(generate_standing_template_run(
        f.db.pool(),
        foreign,
        template.summary.id,
        f.run(&template)
    )
    .await
    .unwrap()
    .is_none());
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM inventory_standing_order_runs")
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[tokio::test]
async fn generation_audit_failure_rolls_back_lines_request_run_and_next_date() {
    let f = Fixture::new().await;
    let template = f.create().await;
    sqlx::raw_sql("CREATE FUNCTION fail_standing_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='inventory.standing_template.request_generated' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_standing_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fail_standing_audit();").execute(f.db.pool()).await.unwrap();
    assert!(generate_standing_template_run(
        f.db.pool(),
        f.actor(),
        template.summary.id,
        f.run(&template)
    )
    .await
    .is_err());
    let current = get_standing_template(f.db.pool(), f.db.facility_id(), template.summary.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(current.summary.next_run_on, template.summary.next_run_on);
    assert!(current.summary.last_requisition_id.is_none());
    for table in [
        "stock_requisitions",
        "stock_requisition_items",
        "inventory_standing_order_runs",
    ] {
        let count: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
            .fetch_one(f.db.pool())
            .await
            .unwrap();
        assert_eq!(count, 0);
    }
}

#[tokio::test]
async fn line_backed_requests_cannot_use_metadata_fulfill_or_arbitrary_supply_dispense() {
    let f = Fixture::new().await;
    let template = f.create().await;
    let request = generate_standing_template_run(
        f.db.pool(),
        f.actor(),
        template.summary.id,
        f.run(&template),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(
        fulfill_requisition(f.db.pool(), f.db.facility_id(), request.id)
            .await
            .is_err()
    );
    assert!(dispense_supply_request(
        f.db.pool(),
        f.db.facility_id(),
        request.id,
        vec![SupplyDispenseLine {
            item_id: f.item,
            location_id: f.fulfilling,
            quantity: 1
        }],
        f.db.owner_user_id()
    )
    .await
    .is_err());
    let saved = get_requisition_review(f.db.pool(), f.db.facility_id(), request.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(saved.items[0].quantity_issued, 0);
    assert_eq!(
        saved.status,
        hms_domain::inventory::RequisitionStatus::Requested
    );
    let moves: i64 = sqlx::query_scalar("SELECT count(*) FROM stock_movements")
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    assert_eq!(moves, 0);
}
