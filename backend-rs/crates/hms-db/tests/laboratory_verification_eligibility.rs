//! Query/actor observations are separate from the immutable rule-regression input.
use hms_db::{
    laboratory::{self, LabResultListFilters, NewLabOrder, NewLabResult, NewSpecimen},
    test_support::TestDb,
};
use hms_domain::laboratory::{
    LabOrderVerificationEligibility as OrderRule, LabPriority,
    LabResultVerificationEligibility as ResultRule,
};
use uuid::Uuid;
struct F {
    db: TestDb,
    patient: Uuid,
    test: Uuid,
}
impl F {
    async fn new() -> Self {
        let db = TestDb::hospital().await.unwrap();
        let patient = db
            .scenario("verification-eligibility")
            .registered_patient()
            .await
            .unwrap()
            .id;
        let test = Uuid::new_v4();
        sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type) VALUES($1,$2,$3,'Synthetic rule test','blood')")
            .bind(test).bind(db.facility_id()).bind(test.to_string()).execute(db.pool()).await.unwrap();
        Self { db, patient, test }
    }
    fn owner(&self) -> Uuid {
        self.db.owner_user_id()
    }
    fn other(&self) -> Uuid {
        Uuid::from_u128(hms_db::provision::LIMITED_USER_ID)
    }
    async fn order(&self) -> Uuid {
        laboratory::create_order(
            self.db.pool(),
            NewLabOrder {
                id: Uuid::new_v4(),
                facility_id: self.db.facility_id(),
                patient_id: self.patient,
                encounter_id: None,
                visit_id: None,
                test_ids: vec![self.test],
                panel_ids: vec![],
                priority: LabPriority::Routine,
                actor_user_id: self.owner(),
            },
        )
        .await
        .unwrap()
        .id
    }
    async fn command(&self, order: Uuid, entrant: Uuid) -> NewLabResult {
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
        NewLabResult {
            id: Uuid::new_v4(),
            facility_id: self.db.facility_id(),
            order_id: order,
            specimen_id: specimen.id,
            patient_id: self.patient,
            test_id: self.test,
            value: "Synthetic observation".into(),
            unit: None,
            actor_user_id: entrant,
        }
    }
    async fn result(&self, order: Uuid, entrant: Uuid) -> Uuid {
        laboratory::create_result(self.db.pool(), self.command(order, entrant).await)
            .await
            .unwrap()
            .id
    }
    async fn detail(&self, id: Uuid, viewer: Uuid) -> hms_domain::laboratory::LabResultListItem {
        laboratory::get_result_by_id_for_viewer(self.db.pool(), self.db.facility_id(), id, viewer)
            .await
            .unwrap()
            .unwrap()
    }
}

#[tokio::test]
async fn off_page_pending_own_entries_control_whole_order_and_actor_switches_do_not_share_facts() {
    let f = F::new().await;
    let order = f.order().await;
    let own = f.result(order, f.owner()).await;
    let other = f.result(order, f.other()).await;
    // Deterministic synthetic pagination, without a timing assumption.
    sqlx::query("UPDATE lab_results SET entered_at='2020-01-01T00:00:00Z' WHERE id=$1")
        .bind(own)
        .execute(f.db.pool())
        .await
        .unwrap();
    let page = laboratory::list_results_for_viewer(
        f.db.pool(),
        f.db.facility_id(),
        None,
        1,
        LabResultListFilters {
            search: Some(order.to_string()),
            ..Default::default()
        },
        f.owner(),
    )
    .await
    .unwrap();
    assert_eq!(page.len(), 1);
    assert_eq!(page[0].id, other);
    assert_eq!(page[0].verification_eligibility, ResultRule::Eligible);
    assert_eq!(
        page[0].order_verification_eligibility,
        OrderRule::OwnEntry,
        "off-page own candidate is part of the whole order"
    );
    let exact =
        laboratory::get_order_by_id_for_viewer(f.db.pool(), f.db.facility_id(), order, f.owner())
            .await
            .unwrap()
            .unwrap();
    assert_eq!(exact.order_verification_eligibility, OrderRule::OwnEntry);
    assert_eq!(
        f.detail(other, f.other()).await.verification_eligibility,
        ResultRule::OwnEntry
    );
    assert_eq!(
        f.detail(other, f.owner()).await.verification_eligibility,
        ResultRule::Eligible
    );
    let wire = serde_json::to_value(&page[0]).unwrap();
    assert!(wire.get("entered_by_user_id").is_none() && wire.get("entered_by_name").is_none());
    assert!(
        !wire.to_string().contains(&f.owner().to_string())
            && !wire.to_string().contains(&f.other().to_string())
    );
}

#[tokio::test]
async fn pending_uses_verified_at_and_null_attribution_and_verified_repeats_keep_their_rules() {
    let f = F::new().await;
    let order = f.order().await;
    let empty =
        laboratory::get_order_by_id_for_viewer(f.db.pool(), f.db.facility_id(), order, f.owner())
            .await
            .unwrap()
            .unwrap();
    assert_eq!(
        empty.order_verification_eligibility,
        OrderRule::NoPendingResults
    );
    assert!(matches!(
        empty.status,
        hms_domain::laboratory::LabOrderStatus::Ordered
    ));
    let result = f.result(order, f.owner()).await;
    sqlx::query("UPDATE lab_results SET status='verified' WHERE id=$1")
        .bind(result)
        .execute(f.db.pool())
        .await
        .unwrap();
    assert_eq!(
        f.detail(result, f.owner()).await.verification_eligibility,
        ResultRule::OwnEntry,
        "status alias cannot suppress a pending candidate"
    );
    assert_eq!(
        f.detail(result, f.other()).await.verification_eligibility,
        ResultRule::Eligible
    );
    sqlx::query("UPDATE lab_results SET entered_by_user_id=NULL WHERE id=$1")
        .bind(result)
        .execute(f.db.pool())
        .await
        .unwrap();
    assert_eq!(
        f.detail(result, f.owner()).await.verification_eligibility,
        ResultRule::Eligible
    );
    assert_eq!(
        f.detail(result, f.owner())
            .await
            .order_verification_eligibility,
        OrderRule::Eligible
    );
    let saved = laboratory::verify_result(f.db.pool(), f.db.facility_id(), result, f.owner())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(saved.verification_eligibility, ResultRule::AlreadyVerified);
    assert_eq!(
        saved.order_verification_eligibility,
        OrderRule::NoPendingResults
    );
    let repeated = laboratory::verify_result(f.db.pool(), f.db.facility_id(), result, f.owner())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        repeated.verification_eligibility,
        ResultRule::AlreadyVerified
    );
}

#[tokio::test]
async fn missing_viewer_or_exact_parent_proof_is_unavailable_and_other_facility_reads_stay_empty() {
    let f = F::new().await;
    let order = f.order().await;
    let result = f.result(order, f.owner()).await;
    let trusted = laboratory::get_result_by_id(f.db.pool(), f.db.facility_id(), result)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(trusted.verification_eligibility, ResultRule::Unavailable);
    assert_eq!(
        trusted.order_verification_eligibility,
        OrderRule::Unavailable
    );
    assert_eq!(
        f.detail(result, Uuid::nil()).await.verification_eligibility,
        ResultRule::Unavailable
    );
    let patient =
        f.db.scenario("eligibility-import-owner")
            .registered_patient()
            .await
            .unwrap()
            .id;
    sqlx::query("UPDATE lab_results SET patient_id=$2 WHERE id=$1")
        .bind(result)
        .bind(patient)
        .execute(f.db.pool())
        .await
        .unwrap();
    assert!(
        laboratory::get_result_by_id_for_viewer(f.db.pool(), f.db.facility_id(), result, f.owner())
            .await
            .unwrap()
            .is_none(),
        "viewer-aware reads never surface inconsistent ownership"
    );
    let malformed = laboratory::get_result_by_id(f.db.pool(), f.db.facility_id(), result)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(malformed.verification_eligibility, ResultRule::Unavailable);
    assert_eq!(
        malformed.order_verification_eligibility,
        OrderRule::Unavailable
    );
    assert!(laboratory::get_result_by_id_for_viewer(
        f.db.pool(),
        Uuid::new_v4(),
        result,
        f.owner()
    )
    .await
    .unwrap()
    .is_none());
}

#[tokio::test]
async fn page_and_batch_response_projections_are_one_statement_and_keep_original_batch_order() {
    let f = F::new().await;
    let mut targets = Vec::new();
    for _ in 0..100 {
        let order = f.order().await;
        f.result(order, f.owner()).await;
        targets.push(order);
    }
    let order = targets[0];
    for limit in [1, 100] {
        let (rows, count) =
            hms_observability::with_request_query_counter(laboratory::list_results_for_viewer(
                f.db.pool(),
                f.db.facility_id(),
                None,
                limit,
                LabResultListFilters::default(),
                f.other(),
            ))
            .await;
        let rows = rows.unwrap();
        assert_eq!(rows.len(), limit as usize);
        assert_eq!(count, 1);
        assert!(rows
            .iter()
            .all(|row| row.order_verification_eligibility == OrderRule::Eligible));
        let (orders, count) =
            hms_observability::with_request_query_counter(laboratory::list_orders_for_viewer(
                f.db.pool(),
                f.db.facility_id(),
                None,
                limit,
                laboratory::LabOrderListFilters::default(),
                f.other(),
            ))
            .await;
        assert_eq!(orders.unwrap().len(), limit as usize);
        assert_eq!(count, 1);
    }
    let mut commands = Vec::new();
    for _ in 0..50 {
        commands.push(f.command(order, f.owner()).await);
    }
    let ids: Vec<Uuid> = commands.iter().map(|command| command.id).collect();
    let (saved, count) =
        hms_observability::with_request_query_counter(laboratory::create_results_for_viewer(
            f.db.pool(),
            f.db.facility_id(),
            order,
            commands,
            f.owner(),
        ))
        .await;
    let saved = saved.unwrap();
    assert_eq!(saved.iter().map(|row| row.id).collect::<Vec<_>>(), ids);
    assert_eq!(count,1,"one instrumented response SELECT; the 50 inserts and commit are separate write work, not a one-query total claim");
    assert!(saved
        .iter()
        .all(|row| row.verification_eligibility == ResultRule::OwnEntry
            && row.order_verification_eligibility == OrderRule::OwnEntry));
}
