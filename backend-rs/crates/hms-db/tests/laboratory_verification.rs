//! Production repository interfaces; baseline RED and repaired execution are queued.
use hms_db::{
    laboratory::{self, NewLabOrder, NewLabResult, NewSpecimen},
    test_support::TestDb,
};
use hms_domain::laboratory::LabPriority;
use uuid::Uuid;

struct Fixture {
    db: TestDb,
    patient: Uuid,
    tests: Vec<Uuid>,
}

impl Fixture {
    async fn new() -> Self {
        let db = TestDb::hospital().await.expect("isolated Docker fixture");
        let patient = db
            .scenario("lab-verification")
            .registered_patient()
            .await
            .unwrap()
            .id;
        let mut tests = Vec::new();
        for _ in 0..3 {
            let id = Uuid::new_v4();
            sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type) VALUES($1,$2,$3,'Synthetic verification test','blood')")
                .bind(id).bind(db.facility_id()).bind(id.to_string()).execute(db.pool()).await.unwrap();
            tests.push(id);
        }
        Self { db, patient, tests }
    }

    fn entrant(&self) -> Uuid {
        self.db.owner_user_id()
    }
    fn verifier(&self) -> Uuid {
        Uuid::from_u128(hms_db::provision::LIMITED_USER_ID)
    }

    async fn order(&self, tests: &[Uuid]) -> Uuid {
        laboratory::create_order(
            self.db.pool(),
            NewLabOrder {
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                patient_id: self.patient,
                encounter_id: None,
                visit_id: None,
                test_ids: tests.to_vec(),
                panel_ids: vec![],
                priority: LabPriority::Routine,
                actor_user_id: self.entrant(),
            },
        )
        .await
        .unwrap()
        .id
    }

    async fn result(&self, order: Uuid, test: Uuid, entrant: Uuid) -> Uuid {
        let specimen = laboratory::create_specimen(
            self.db.pool(),
            NewSpecimen {
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                order_id: order,
                patient_id: self.patient,
                specimen_type: "blood".into(),
                actor_user_id: entrant,
            },
        )
        .await
        .unwrap();
        laboratory::create_result(
            self.db.pool(),
            NewLabResult {
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                order_id: order,
                specimen_id: specimen.id,
                patient_id: self.patient,
                test_id: test,
                value: "Synthetic observation".into(),
                unit: Some("entered-unit".into()),
                actor_user_id: entrant,
            },
        )
        .await
        .unwrap()
        .id
    }

    async fn status(&self, order: Uuid) -> String {
        sqlx::query_scalar("SELECT status FROM lab_orders WHERE id=$1")
            .bind(order)
            .fetch_one(self.db.pool())
            .await
            .unwrap()
    }

    async fn evidence(&self) -> String {
        // Only a scalar fingerprint leaves the database; no clinical body is logged.
        sqlx::query_scalar("SELECT md5(jsonb_build_object('orders',(SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM lab_orders o),'results',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM lab_results r),'audit',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM audit_events a))::text)")
            .fetch_one(self.db.pool()).await.unwrap()
    }
}

#[tokio::test]
async fn single_verification_refuses_the_entrant_without_changing_result_order_or_audit() {
    let f = Fixture::new().await;
    let order = f.order(&f.tests[..1]).await;
    let result = f.result(order, f.tests[0], f.entrant()).await;
    let before = f.evidence().await;
    let refused =
        laboratory::verify_result(f.db.pool(), f.db.facility_id(), result, f.entrant()).await;
    assert!(
        refused.is_err(),
        "RED: a result entrant cannot verify that result"
    );
    assert!(
        before == f.evidence().await,
        "definite refusal has no business effects"
    );
    let verified = laboratory::verify_result(f.db.pool(), f.db.facility_id(), result, f.verifier())
        .await
        .unwrap()
        .unwrap();
    assert!(verified.verified_at.is_some() && verified.unit.as_deref() == Some("entered-unit"));
    assert_eq!(f.status(order).await, "verified");
    let saved = f.evidence().await;
    laboratory::verify_result(f.db.pool(), f.db.facility_id(), result, f.verifier())
        .await
        .unwrap();
    assert!(
        saved == f.evidence().await,
        "already verified repeat preserves original attribution and audit"
    );
}

#[tokio::test]
async fn both_bulk_selectors_refuse_a_mixed_entrant_batch_before_any_update() {
    for by_order in [false, true] {
        let f = Fixture::new().await;
        let order = f.order(&f.tests[..2]).await;
        let own = f.result(order, f.tests[0], f.entrant()).await;
        let other = f.result(order, f.tests[1], f.verifier()).await;
        let before = f.evidence().await;
        let selected_result_ids = [own, other];
        let refused = laboratory::verify_results(
            f.db.pool(),
            f.db.facility_id(),
            by_order.then_some(order),
            if by_order { &[] } else { &selected_result_ids },
            f.entrant(),
        )
        .await;
        assert!(
            refused.is_err(),
            "RED: neither bulk selector may partially verify a mixed entrant batch"
        );
        assert!(
            before == f.evidence().await,
            "whole batch, order and audit stay exact"
        );
    }
}

#[tokio::test]
async fn single_verification_requires_all_entered_and_all_missing_test_results() {
    let f = Fixture::new().await;
    let order = f.order(&f.tests).await;
    let first = f.result(order, f.tests[0], f.entrant()).await;
    let second = f.result(order, f.tests[1], f.entrant()).await;
    for result in [first, second] {
        laboratory::verify_result(f.db.pool(), f.db.facility_id(), result, f.verifier())
            .await
            .unwrap();
        assert_eq!(
            f.status(order).await,
            "result_entered",
            "RED: an unverified or missing required result prevents completion"
        );
    }
    let last = f.result(order, f.tests[2], f.entrant()).await;
    laboratory::verify_result(f.db.pool(), f.db.facility_id(), last, f.verifier())
        .await
        .unwrap();
    assert_eq!(f.status(order).await, "verified");
}

#[tokio::test]
async fn order_bulk_verification_does_not_complete_an_order_with_a_missing_result() {
    let f = Fixture::new().await;
    let order = f.order(&f.tests[..2]).await;
    f.result(order, f.tests[0], f.entrant()).await;
    assert_eq!(
        laboratory::verify_results(
            f.db.pool(),
            f.db.facility_id(),
            Some(order),
            &[],
            f.verifier()
        )
        .await
        .unwrap(),
        1
    );
    assert_eq!(
        f.status(order).await,
        "result_entered",
        "RED: all entered results being verified does not supply a missing test result"
    );
    f.result(order, f.tests[1], f.entrant()).await;
    assert_eq!(
        laboratory::verify_results(
            f.db.pool(),
            f.db.facility_id(),
            Some(order),
            &[],
            f.verifier()
        )
        .await
        .unwrap(),
        1
    );
    assert_eq!(f.status(order).await, "verified");
}

#[tokio::test]
async fn id_bulk_verification_completes_only_the_orders_whose_results_are_complete() {
    let f = Fixture::new().await;
    let complete = f.order(&f.tests[..1]).await;
    let partial = f.order(&f.tests[..2]).await;
    let first = f.result(complete, f.tests[0], f.entrant()).await;
    let second = f.result(partial, f.tests[0], f.entrant()).await;
    assert_eq!(
        laboratory::verify_results(
            f.db.pool(),
            f.db.facility_id(),
            None,
            &[second, first],
            f.verifier()
        )
        .await
        .unwrap(),
        2
    );
    assert_eq!(f.status(complete).await, "verified");
    assert_eq!(
        f.status(partial).await,
        "result_entered",
        "RED: another order's completion cannot complete this order"
    );
    let last = f.result(partial, f.tests[1], f.entrant()).await;
    laboratory::verify_results(f.db.pool(), f.db.facility_id(), None, &[last], f.verifier())
        .await
        .unwrap();
    assert_eq!(f.status(partial).await, "verified");
}

#[tokio::test]
async fn simultaneous_last_result_verifications_serialize_and_complete_the_order() {
    let f = Fixture::new().await;
    let order = f.order(&f.tests[..2]).await;
    let first = f.result(order, f.tests[0], f.entrant()).await;
    let second = f.result(order, f.tests[1], f.entrant()).await;
    let mut gate = f.db.pool().begin().await.unwrap();
    let pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut *gate)
        .await
        .unwrap();
    sqlx::query("SELECT id FROM lab_orders WHERE id=$1 FOR UPDATE")
        .bind(order)
        .execute(&mut *gate)
        .await
        .unwrap();
    let mut tasks = tokio::task::JoinSet::new();
    for result in [first, second] {
        let pool = f.db.pool().clone();
        let facility = f.db.facility_id();
        let verifier = f.verifier();
        tasks.spawn(
            async move { laboratory::verify_result(&pool, facility, result, verifier).await },
        );
    }
    let observed = tokio::time::timeout(std::time::Duration::from_secs(8), async {
        loop {
            let blocked: i64 = sqlx::query_scalar("WITH RECURSIVE blocked(pid) AS (SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid)) UNION SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid=ANY(pg_blocking_pids(a.pid)) WHERE a.datname=current_database()) SELECT count(*) FROM blocked")
                .bind(pid).fetch_one(f.db.pool()).await.unwrap();
            if blocked == 2 { break; }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    }).await;
    gate.rollback().await.unwrap();
    // Always release the owned gate and join both tasks before behavioral assertions.
    let completed = tokio::time::timeout(std::time::Duration::from_secs(8), async {
        let mut results = Vec::new();
        while let Some(result) = tasks.join_next().await {
            results.push(result);
        }
        results
    })
    .await;
    if completed.is_err() {
        tasks.abort_all();
        while tasks.join_next().await.is_some() {}
    }
    for result in completed.expect("owned verification tasks finish after gate release") {
        result.unwrap().unwrap().unwrap();
    }
    assert!(
        observed.is_ok(),
        "both real transactions reached the held parent"
    );
    assert_eq!(f.status(order).await, "verified");
}

#[tokio::test]
async fn verification_keeps_child_publication_fk_locks_compatible_and_missing_result_pending() {
    for bulk in [false, true] {
        let f = Fixture::new().await;
        let order = f.order(&f.tests[..2]).await;
        let first = f.result(order, f.tests[0], f.entrant()).await;
        let specimen = laboratory::create_specimen(
            f.db.pool(),
            NewSpecimen {
                id: Uuid::new_v4(),
                facility_id: f.db.facility_id(),
                order_id: order,
                patient_id: f.patient,
                specimen_type: "blood".into(),
                actor_user_id: f.entrant(),
            },
        )
        .await
        .unwrap();
        let result = NewLabResult {
            id: Uuid::new_v4(),
            facility_id: f.db.facility_id(),
            order_id: order,
            specimen_id: specimen.id,
            patient_id: f.patient,
            test_id: f.tests[1],
            value: "Synthetic concurrent observation".into(),
            unit: None,
            actor_user_id: f.entrant(),
        };
        let published_result = result.id;
        // A separate observer runs AFTER the immediate FK checks (RI_* sorts
        // before zz_*). No production guard is disabled or replaced. The real
        // publisher pauses after retaining the parent's FK KEY SHARE and before
        // its existing parent status update.
        sqlx::query("CREATE FUNCTION zz_lab_verification_publication() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(91823471); RETURN NEW; END $$")
            .execute(f.db.pool()).await.unwrap();
        sqlx::query(&format!("CREATE TRIGGER zz_lab_verification_publication AFTER INSERT ON lab_results FOR EACH ROW WHEN (NEW.id='{}'::uuid) EXECUTE FUNCTION zz_lab_verification_publication()", result.id))
            .execute(f.db.pool()).await.unwrap();
        let mut gate = f.db.pool().begin().await.unwrap();
        let pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
            .fetch_one(&mut *gate)
            .await
            .unwrap();
        sqlx::query("SELECT pg_advisory_xact_lock(91823471)")
            .execute(&mut *gate)
            .await
            .unwrap();
        let mut tasks = tokio::task::JoinSet::new();
        let pool = f.db.pool().clone();
        let facility = f.db.facility_id();
        tasks.spawn(async move {
            let created = if bulk {
                laboratory::create_results(&pool, facility, order, vec![result])
                    .await
                    .map(|_| ())
            } else {
                laboratory::create_result(&pool, result).await.map(|_| ())
            };
            (true, created)
        });
        let observed = tokio::time::timeout(std::time::Duration::from_secs(8), async {
            loop {
                let blocked: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid)))")
                    .bind(pid).fetch_one(f.db.pool()).await.unwrap();
                if blocked { break; }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        }).await;
        let mut probe = f.db.pool().begin().await.unwrap();
        let exclusive = sqlx::query("SELECT id FROM lab_orders WHERE id=$1 FOR UPDATE NOWAIT")
            .bind(order)
            .execute(&mut *probe)
            .await;
        let retained_fk = exclusive
            .as_ref()
            .err()
            .and_then(sqlx::Error::as_database_error)
            .and_then(|error| error.code())
            .is_some_and(|code| code == "55P03");
        probe.rollback().await.unwrap();
        let pool = f.db.pool().clone();
        let verifier = f.verifier();
        tasks.spawn(async move {
            (
                false,
                laboratory::verify_result(&pool, facility, first, verifier)
                    .await
                    .map(|_| ()),
            )
        });
        let early =
            tokio::time::timeout(std::time::Duration::from_secs(4), tasks.join_next()).await;
        let during = f.status(order).await;
        let first_verified: bool = sqlx::query_scalar("SELECT status='verified' AND verified_at IS NOT NULL AND verified_by_user_id=$2 FROM lab_results WHERE id=$1")
            .bind(first).bind(verifier).fetch_one(f.db.pool()).await.unwrap();
        gate.rollback().await.unwrap();
        let rest = tokio::time::timeout(std::time::Duration::from_secs(8), async {
            let mut results = Vec::new();
            while let Some(result) = tasks.join_next().await {
                results.push(result);
            }
            results
        })
        .await;
        if rest.is_err() {
            tasks.abort_all();
            while tasks.join_next().await.is_some() {}
        }
        sqlx::query("DROP TRIGGER zz_lab_verification_publication ON lab_results")
            .execute(f.db.pool())
            .await
            .unwrap();
        sqlx::query("DROP FUNCTION zz_lab_verification_publication()")
            .execute(f.db.pool())
            .await
            .unwrap();
        assert!(
            observed.is_ok(),
            "actual publisher reached the owned post-FK observer"
        );
        assert!(
            retained_fk,
            "actual publisher retains conflicting parent FK proof"
        );
        let (is_publisher, verified) = early
            .expect("verification must not wait on the publisher's FK lock")
            .unwrap()
            .unwrap();
        assert!(!is_publisher && verified.is_ok());
        assert!(first_verified, "the contended verification actually persisted the distinct reviewer's result before publication resumes");
        for completed in rest.expect("owned transactions finish after observer release") {
            completed.unwrap().1.unwrap();
        }
        let published: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM lab_results WHERE id=$1 AND status='entered' AND verified_at IS NULL)")
            .bind(published_result).fetch_one(f.db.pool()).await.unwrap();
        assert!(
            published,
            "the real publisher committed its new unverified result"
        );
        assert_eq!(
            during, "result_entered",
            "unpublished/missing required result cannot complete the order"
        );
        assert_eq!(f.status(order).await, "result_entered");
    }
}

#[tokio::test]
async fn cancellation_commits_ahead_of_an_inflight_result_without_reopening_the_order() {
    let f = Fixture::new().await;
    let order = f.order(&f.tests[..1]).await;
    let specimen = laboratory::create_specimen(
        f.db.pool(),
        NewSpecimen {
            id: Uuid::new_v4(),
            facility_id: f.db.facility_id(),
            order_id: order,
            patient_id: f.patient,
            specimen_type: "blood".into(),
            actor_user_id: f.entrant(),
        },
    )
    .await
    .unwrap();
    let result_id = Uuid::new_v4();
    let result = NewLabResult {
        id: result_id,
        facility_id: f.db.facility_id(),
        order_id: order,
        specimen_id: specimen.id,
        patient_id: f.patient,
        test_id: f.tests[0],
        value: "Synthetic concurrent result".into(),
        unit: None,
        actor_user_id: f.entrant(),
    };
    sqlx::query("CREATE FUNCTION zz_lab_cancel_publication() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(91823472); RETURN NEW; END $$")
        .execute(f.db.pool()).await.unwrap();
    sqlx::query("CREATE TRIGGER zz_lab_cancel_publication AFTER INSERT ON lab_results FOR EACH ROW EXECUTE FUNCTION zz_lab_cancel_publication()")
        .execute(f.db.pool()).await.unwrap();
    let mut gate = f.db.pool().begin().await.unwrap();
    let pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut *gate)
        .await
        .unwrap();
    sqlx::query("SELECT pg_advisory_xact_lock(91823472)")
        .execute(&mut *gate)
        .await
        .unwrap();
    let pool = f.db.pool().clone();
    let mut publisher = tokio::spawn(async move { laboratory::create_result(&pool, result).await });
    let observed = tokio::time::timeout(std::time::Duration::from_secs(8), async {
        loop {
            let blocked: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid)))")
                .bind(pid).fetch_one(f.db.pool()).await.unwrap();
            if blocked { break; }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    }).await;
    let cancellation = tokio::time::timeout(
        std::time::Duration::from_secs(4),
        laboratory::cancel_order(f.db.pool(), f.db.facility_id(), order, f.entrant(), None),
    )
    .await;
    gate.rollback().await.unwrap();
    let publication = tokio::time::timeout(std::time::Duration::from_secs(8), &mut publisher).await;
    if publication.is_err() {
        publisher.abort();
        let _ = publisher.await;
    }

    assert!(
        observed.is_ok(),
        "the real result publication reached the held insert trigger"
    );
    assert_eq!(
        cancellation.unwrap().unwrap().unwrap().status,
        hms_domain::laboratory::LabOrderStatus::Cancelled
    );
    assert!(publication.unwrap().unwrap().is_err());
    let published: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM lab_results WHERE id=$1)")
            .bind(result_id)
            .fetch_one(f.db.pool())
            .await
            .unwrap();
    assert!(!published);
    assert_eq!(f.status(order).await, "cancelled");
}

#[tokio::test]
async fn unattributed_entrants_and_already_verified_own_repeats_preserve_existing_policy() {
    let f = Fixture::new().await;
    let order = f.order(&f.tests[..1]).await;
    let unknown = f.result(order, f.tests[0], f.entrant()).await;
    // Historical nullable attribution is not an invented known entrant.
    sqlx::query("UPDATE lab_results SET entered_by_user_id=NULL WHERE id=$1")
        .bind(unknown)
        .execute(f.db.pool())
        .await
        .unwrap();
    laboratory::verify_result(f.db.pool(), f.db.facility_id(), unknown, f.entrant())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(f.status(order).await, "verified");

    let another = f.order(&f.tests[..1]).await;
    let own = f.result(another, f.tests[0], f.entrant()).await;
    laboratory::verify_result(f.db.pool(), f.db.facility_id(), own, f.verifier())
        .await
        .unwrap()
        .unwrap();
    let before = f.evidence().await;
    laboratory::verify_result(f.db.pool(), f.db.facility_id(), own, f.entrant())
        .await
        .unwrap()
        .unwrap();
    assert!(
        before == f.evidence().await,
        "an entrant's already-verified readback cannot rewrite the original reviewer"
    );
    assert_eq!(
        laboratory::verify_results(
            f.db.pool(),
            f.db.facility_id(),
            Some(another),
            &[],
            f.entrant()
        )
        .await
        .unwrap(),
        0
    );
    assert!(before == f.evidence().await);
}

#[tokio::test]
async fn every_existing_specimen_result_for_one_required_test_must_be_verified() {
    let f = Fixture::new().await;
    let order = f.order(&f.tests[..1]).await;
    let first = f.result(order, f.tests[0], f.entrant()).await;
    let second = f.result(order, f.tests[0], f.entrant()).await;
    laboratory::verify_result(f.db.pool(), f.db.facility_id(), first, f.verifier())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        f.status(order).await,
        "result_entered",
        "one verified specimen result does not verify another entered result"
    );
    assert_eq!(
        laboratory::verify_results(
            f.db.pool(),
            f.db.facility_id(),
            None,
            &[second],
            f.verifier()
        )
        .await
        .unwrap(),
        1
    );
    assert_eq!(f.status(order).await, "verified");
}

#[tokio::test]
async fn a_malformed_result_patient_cannot_clear_the_parent_order() {
    let f = Fixture::new().await;
    let order = f.order(&f.tests[..1]).await;
    let first = f.result(order, f.tests[0], f.entrant()).await;
    let foreign = f.result(order, f.tests[0], f.entrant()).await;
    let other_patient =
        f.db.scenario("lab-verification-foreign-owner")
            .registered_patient()
            .await
            .unwrap()
            .id;
    // Model retained malformed import ownership without changing a legitimate
    // public producer or relaxing its checks. Only the eligible result is sent
    // through verification; the other row cannot supply completion evidence.
    sqlx::query("UPDATE lab_results SET patient_id=$2,status='verified',verified_at=now(),verified_by_user_id=$3 WHERE id=$1")
        .bind(foreign).bind(other_patient).bind(f.verifier()).execute(f.db.pool()).await.unwrap();
    laboratory::verify_result(f.db.pool(), f.db.facility_id(), first, f.verifier())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        f.status(order).await,
        "result_entered",
        "malformed patient ownership cannot satisfy completion"
    );
}
