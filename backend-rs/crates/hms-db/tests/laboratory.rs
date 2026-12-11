use hms_db::laboratory::{
    LabCatalogFilters, LabOrderListFilters, LabResultListFilters, NewLabOrder, NewLabResult,
    NewSpecimen,
};
use hms_db::test_support::TestDatabase;
use hms_domain::deployment::DeploymentProfile;
use hms_domain::laboratory::{LabOrderStatus, LabPriority};

#[tokio::test]
async fn laboratory_repository_filters_orders_and_results_for_worklists() {
    let (_database, pool) = TestDatabase::provisioned(DeploymentProfile::Hospital)
        .await
        .expect("hospital fixture is available");

    let facility_id = hms_db::facilities::facility_id_by_code(&pool, "HMS")
        .await
        .expect("facility query succeeds")
        .expect("facility exists");
    let owner_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM users WHERE facility_id = $1 AND email = 'owner@hms.local'",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("owner exists");
    let patient_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM patients WHERE facility_id = $1 ORDER BY created_at, id LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("patient exists");
    let test_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM lab_tests WHERE facility_id = $1 ORDER BY created_at, id LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("lab test exists");

    let chemistry_catalog = hms_db::laboratory::list_test_catalog_page(
        &pool,
        facility_id,
        None,
        25,
        LabCatalogFilters {
            category: Some("chemistry".to_owned()),
            is_active: Some(true),
            ..Default::default()
        },
    )
    .await
    .expect("catalog category filter loads");
    assert!(!chemistry_catalog.is_empty());
    assert!(chemistry_catalog
        .iter()
        .all(|test| test.category.as_deref() == Some("chemistry") && test.is_active));

    let searched_catalog = hms_db::laboratory::list_test_catalog_page(
        &pool,
        facility_id,
        None,
        25,
        LabCatalogFilters {
            search: Some("glucose".to_owned()),
            is_system_default: Some(true),
            ..Default::default()
        },
    )
    .await
    .expect("catalog search filter loads");
    assert!(searched_catalog
        .iter()
        .any(|test| test.name.to_lowercase().contains("glucose")));

    let source_definition = writer_source_definition(&pool, facility_id, test_id).await;
    seed_writer_billing(&pool, facility_id, patient_id, owner_id, None).await;
    let billing_before = writer_billing_fingerprint(&pool, facility_id).await;
    let capture_before: chrono::DateTime<chrono::Utc> =
        sqlx::query_scalar("SELECT clock_timestamp()")
            .fetch_one(&pool)
            .await
            .expect("pre-publication database time loads");
    let pending_order = create_order(&pool, facility_id, patient_id, test_id, owner_id)
        .await
        .expect("pending order is created");
    assert_eq!(
        writer_billing_fingerprint(&pool, facility_id).await,
        billing_before
    );
    let entered_order = create_order(&pool, facility_id, patient_id, test_id, owner_id)
        .await
        .expect("entered order is created");
    assert_eq!(
        writer_billing_fingerprint(&pool, facility_id).await,
        billing_before
    );
    let verified_order = create_order(&pool, facility_id, patient_id, test_id, owner_id)
        .await
        .expect("verified order is created");
    assert_eq!(
        writer_billing_fingerprint(&pool, facility_id).await,
        billing_before
    );

    let capture_after: chrono::DateTime<chrono::Utc> =
        sqlx::query_scalar("SELECT clock_timestamp()")
            .fetch_one(&pool)
            .await
            .expect("post-publication database time loads");
    let mut historical_definitions = Vec::new();
    for order in [&pending_order, &entered_order, &verified_order] {
        let persisted = writer_persisted_definition(&pool, facility_id, order.id, test_id).await;
        let read = hms_db::laboratory::get_order_by_id(&pool, facility_id, order.id)
            .await
            .expect("real compatibility-writer order reads")
            .expect("order exists");
        assert_eq!(read.order_tests.len(), 1);
        assert_eq!(read.order_tests[0].test.id, test_id);
        let definition = assert_writer_definition(
            &read.order_tests[0].test.ordered_definition,
            &source_definition,
            &persisted,
            capture_before,
            capture_after,
        );
        historical_definitions.push((order.id, persisted, definition));
    }
    assert_eq!(
        writer_billing_fingerprint(&pool, facility_id).await,
        billing_before
    );
    writer_correct_current_source(&pool, facility_id, test_id, &source_definition).await;
    for (order_id, persisted, _) in &historical_definitions {
        assert!(
            writer_persisted_definition(&pool, facility_id, *order_id, test_id).await == *persisted,
            "trusted current correction retains each full historical tuple"
        );
    }
    assert_eq!(
        writer_billing_fingerprint(&pool, facility_id).await,
        billing_before
    );
    for (order_id, persisted, _) in &historical_definitions {
        writer_reject_snapshot_rewrite(&pool, facility_id, *order_id, test_id).await;
        assert!(
            writer_persisted_definition(&pool, facility_id, *order_id, test_id).await == *persisted,
            "refused direct rewrite retains all eight historical fields"
        );
    }
    assert_eq!(
        writer_billing_fingerprint(&pool, facility_id).await,
        billing_before
    );

    let entered_result = create_result_for_order(
        &pool,
        facility_id,
        patient_id,
        test_id,
        entered_order.id,
        owner_id,
        "entered",
    )
    .await
    .expect("entered result is created");
    let verified_result = create_result_for_order(
        &pool,
        facility_id,
        patient_id,
        test_id,
        verified_order.id,
        uuid::Uuid::from_u128(hms_db::provision::LIMITED_USER_ID),
        "verified",
    )
    .await
    .expect("verified result is created");
    hms_db::laboratory::verify_result(&pool, facility_id, verified_result.id, owner_id)
        .await
        .expect("result verification succeeds")
        .expect("verified result exists");

    assert!(entered_result.ordered_definition == historical_definitions[1].2);
    assert!(verified_result.ordered_definition == historical_definitions[2].2);
    assert_eq!(
        writer_billing_fingerprint(&pool, facility_id).await,
        billing_before
    );

    let ordered = hms_db::laboratory::list_orders(
        &pool,
        facility_id,
        None,
        25,
        LabOrderListFilters {
            status: Some(LabOrderStatus::Ordered),
            ..Default::default()
        },
    )
    .await
    .expect("ordered worklist loads");
    assert!(ordered.iter().any(|order| order.id == pending_order.id));
    assert!(ordered
        .iter()
        .all(|order| matches!(order.status, LabOrderStatus::Ordered)));
    assert!(!ordered.iter().any(|order| order.id == entered_order.id));
    assert!(!ordered.iter().any(|order| order.id == verified_order.id));

    let result_entered = hms_db::laboratory::list_orders(
        &pool,
        facility_id,
        None,
        25,
        LabOrderListFilters {
            status: Some(LabOrderStatus::ResultEntered),
            ..Default::default()
        },
    )
    .await
    .expect("result-entered worklist loads");
    assert!(result_entered
        .iter()
        .any(|order| order.id == entered_order.id));
    let entered_worklist_order = result_entered
        .iter()
        .find(|order| order.id == entered_order.id)
        .expect("entered order is present");
    assert_eq!(entered_worklist_order.specimens.len(), 1);
    assert_eq!(
        entered_worklist_order.specimens[0].id,
        entered_result.specimen_id
    );
    assert_eq!(
        entered_worklist_order.specimens[0].order_id,
        entered_order.id
    );
    assert!(!result_entered
        .iter()
        .any(|order| order.id == pending_order.id));
    assert!(!result_entered
        .iter()
        .any(|order| order.id == verified_order.id));

    let provider_orders = hms_db::laboratory::list_orders(
        &pool,
        facility_id,
        None,
        25,
        LabOrderListFilters {
            priority: Some(LabPriority::Routine),
            ordering_provider: Some(owner_id),
            search: Some(pending_order.id.to_string()),
            ..Default::default()
        },
    )
    .await
    .expect("provider/search filtered worklist loads");
    assert!(provider_orders
        .iter()
        .any(|order| order.id == pending_order.id));

    sqlx::query("UPDATE lab_results SET is_critical = TRUE WHERE id = $1")
        .bind(entered_result.id)
        .execute(&pool)
        .await
        .expect("critical result flag updates");

    let unverified_results = hms_db::laboratory::list_results(
        &pool,
        facility_id,
        None,
        25,
        LabResultListFilters {
            is_verified: Some(false),
            ..Default::default()
        },
    )
    .await
    .expect("unverified result worklist loads");
    assert!(unverified_results
        .iter()
        .any(|result| result.id == entered_result.id));
    assert!(!unverified_results
        .iter()
        .any(|result| result.id == verified_result.id));

    let verified_results = hms_db::laboratory::list_results(
        &pool,
        facility_id,
        None,
        25,
        LabResultListFilters {
            is_verified: Some(true),
            ..Default::default()
        },
    )
    .await
    .expect("verified result worklist loads");
    assert!(verified_results
        .iter()
        .any(|result| result.id == verified_result.id));
    assert!(!verified_results
        .iter()
        .any(|result| result.id == entered_result.id));

    let critical_results = hms_db::laboratory::list_results(
        &pool,
        facility_id,
        None,
        25,
        LabResultListFilters {
            critical_only: true,
            search: Some(entered_result.order_id.to_string()),
            ..Default::default()
        },
    )
    .await
    .expect("critical result worklist loads");
    assert!(critical_results
        .iter()
        .any(|result| result.id == entered_result.id && result.is_critical));

    for (order_id, persisted, definition) in &historical_definitions {
        let read = hms_db::laboratory::get_order_by_id(&pool, facility_id, *order_id)
            .await
            .expect("later production order read succeeds")
            .expect("order exists");
        assert!(read.order_tests[0].test.ordered_definition == *definition);
        assert!(
            writer_persisted_definition(&pool, facility_id, *order_id, test_id).await == *persisted,
            "result creation, verification and worklist reads retain all eight historical fields"
        );
    }
    for (result_id, definition) in [
        (entered_result.id, &historical_definitions[1].2),
        (verified_result.id, &historical_definitions[2].2),
    ] {
        let read = hms_db::laboratory::get_result_by_id(&pool, facility_id, result_id)
            .await
            .expect("later production result read succeeds")
            .expect("result exists");
        assert!(&read.ordered_definition == definition);
    }
    assert!(
        ordered
            .iter()
            .find(|order| order.id == pending_order.id)
            .unwrap()
            .order_tests[0]
            .test
            .ordered_definition
            == historical_definitions[0].2
    );
    assert!(
        entered_worklist_order.order_tests[0]
            .test
            .ordered_definition
            == historical_definitions[1].2
    );
    assert!(
        verified_results
            .iter()
            .find(|result| result.id == verified_result.id)
            .unwrap()
            .ordered_definition
            == historical_definitions[2].2
    );
    assert!(
        critical_results
            .iter()
            .find(|result| result.id == entered_result.id)
            .unwrap()
            .ordered_definition
            == historical_definitions[1].2
    );
    assert_eq!(
        writer_billing_fingerprint(&pool, facility_id).await,
        billing_before
    );
}

#[tokio::test]
async fn laboratory_specimen_collection_preserves_existing_order_progress() {
    let (_database, pool) = TestDatabase::provisioned(DeploymentProfile::Hospital)
        .await
        .expect("hospital fixture is available");

    let facility_id = hms_db::facilities::facility_id_by_code(&pool, "HMS")
        .await
        .expect("facility query succeeds")
        .expect("facility exists");
    let owner_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM users WHERE facility_id = $1 AND email = 'owner@hms.local'",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("owner exists");
    let patient_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM patients WHERE facility_id = $1 ORDER BY created_at, id LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("patient exists");
    let test_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM lab_tests WHERE facility_id = $1 ORDER BY created_at, id LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("lab test exists");

    for (initial, expected) in [
        (LabOrderStatus::Ordered, LabOrderStatus::SpecimenCollected),
        (
            LabOrderStatus::SpecimenCollected,
            LabOrderStatus::SpecimenCollected,
        ),
        (LabOrderStatus::ResultEntered, LabOrderStatus::ResultEntered),
        (LabOrderStatus::Verified, LabOrderStatus::Verified),
        (LabOrderStatus::Cancelled, LabOrderStatus::Cancelled),
    ] {
        let order = create_order(&pool, facility_id, patient_id, test_id, owner_id)
            .await
            .expect("synthetic order is created");
        let initial_status = serde_json::to_value(initial)
            .expect("order phase serializes")
            .as_str()
            .expect("order phase is a string")
            .to_owned();
        let expected_status = serde_json::to_value(expected)
            .expect("expected order phase serializes")
            .as_str()
            .expect("expected order phase is a string")
            .to_owned();
        let prior_activity = sqlx::query_scalar::<_, chrono::DateTime<chrono::Utc>>(
            "UPDATE lab_orders SET status=$1,updated_at=now()-interval '1 minute' \
             WHERE facility_id=$2 AND id=$3 RETURNING updated_at",
        )
        .bind(initial_status)
        .bind(facility_id)
        .bind(order.id)
        .fetch_one(&pool)
        .await
        .expect("existing parent phase is arranged");
        let specimen_id = uuid::Uuid::new_v4();
        let specimen = hms_db::laboratory::create_specimen(
            &pool,
            NewSpecimen {
                id: specimen_id,
                facility_id,
                order_id: order.id,
                patient_id,
                specimen_type: "blood".to_owned(),
                actor_user_id: owner_id,
            },
        )
        .await
        .expect("later specimen is recorded through the repository");
        assert!(
            specimen.id == specimen_id
                && specimen.order_id == order.id
                && specimen.patient_id == patient_id,
            "returned specimen keeps the requested local care context"
        );
        assert!(matches!(
            specimen.status,
            hms_domain::laboratory::SpecimenStatus::Collected
        ));
        let (persisted_status, activity_advanced) = sqlx::query_as::<_, (String, bool)>(
            "SELECT status,updated_at>$3 FROM lab_orders WHERE facility_id=$1 AND id=$2",
        )
        .bind(facility_id)
        .bind(order.id)
        .bind(prior_activity)
        .fetch_one(&pool)
        .await
        .expect("persisted local parent phase is read");
        assert_eq!(persisted_status, expected_status);
        assert!(
            activity_advanced,
            "new specimen still records parent activity"
        );
        let persisted =
            sqlx::query_as::<_, (uuid::Uuid, uuid::Uuid, uuid::Uuid, uuid::Uuid, String)>(
                "SELECT facility_id,order_id,patient_id,collected_by_user_id,status \
             FROM lab_specimens WHERE id=$1",
            )
            .bind(specimen_id)
            .fetch_one(&pool)
            .await
            .expect("persisted specimen is read");
        assert!(
            persisted.0 == facility_id
                && persisted.1 == order.id
                && persisted.2 == patient_id
                && persisted.3 == owner_id,
            "persisted specimen retains its facility, parent, patient and actor"
        );
        assert_eq!(persisted.4, "collected");
    }
}

async fn create_order(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
    patient_id: uuid::Uuid,
    test_id: uuid::Uuid,
    owner_id: uuid::Uuid,
) -> anyhow::Result<hms_domain::laboratory::LabOrderListItem> {
    hms_db::laboratory::create_order(
        pool,
        NewLabOrder {
            id: uuid::Uuid::new_v4(),
            facility_id,
            patient_id,
            encounter_id: None,
            visit_id: None,
            test_ids: vec![test_id],
            panel_ids: Vec::new(),
            priority: LabPriority::Routine,
            actor_user_id: owner_id,
        },
    )
    .await
}

async fn create_result_for_order(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
    patient_id: uuid::Uuid,
    test_id: uuid::Uuid,
    order_id: uuid::Uuid,
    owner_id: uuid::Uuid,
    value: &str,
) -> anyhow::Result<hms_domain::laboratory::LabResultListItem> {
    let specimen = hms_db::laboratory::create_specimen(
        pool,
        NewSpecimen {
            id: uuid::Uuid::new_v4(),
            facility_id,
            order_id,
            patient_id,
            specimen_type: "blood".to_owned(),
            actor_user_id: owner_id,
        },
    )
    .await?;

    hms_db::laboratory::create_result(
        pool,
        NewLabResult {
            id: uuid::Uuid::new_v4(),
            facility_id,
            specimen_id: specimen.id,
            order_id,
            patient_id,
            test_id,
            value: value.to_owned(),
            unit: None,
            actor_user_id: owner_id,
        },
    )
    .await
}

type WriterSourceDefinition = (i64, String, String, Option<String>, String, Option<String>);
type WriterPersistedDefinition = (
    String,
    Option<i64>,
    Option<chrono::DateTime<chrono::Utc>>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

async fn writer_source_definition(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
    test_id: uuid::Uuid,
) -> WriterSourceDefinition {
    sqlx::query_as(
        "SELECT version, code, name, category, specimen_type, result_unit FROM lab_tests WHERE facility_id = $1 AND id = $2",
    )
    .bind(facility_id)
    .bind(test_id)
    .fetch_one(pool)
    .await
    .expect("actual current laboratory definition loads")
}

async fn writer_persisted_definition(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
    order_id: uuid::Uuid,
    test_id: uuid::Uuid,
) -> WriterPersistedDefinition {
    sqlx::query_as(
        r#"
        SELECT binding.definition_snapshot_state, binding.definition_catalog_version,
               binding.definition_captured_at, binding.definition_code,
               binding.definition_name, binding.definition_category,
               binding.definition_specimen_type, binding.definition_result_unit
        FROM lab_order_tests binding
        JOIN lab_orders orders ON orders.id = binding.order_id
        WHERE orders.facility_id = $1 AND binding.order_id = $2 AND binding.test_id = $3
        "#,
    )
    .bind(facility_id)
    .bind(order_id)
    .bind(test_id)
    .fetch_one(pool)
    .await
    .expect("actual persisted eight-field ordered definition loads")
}

fn assert_writer_definition(
    actual: &hms_domain::laboratory::LabOrderedDefinition,
    source: &WriterSourceDefinition,
    persisted: &WriterPersistedDefinition,
    before: chrono::DateTime<chrono::Utc>,
    after: chrono::DateTime<chrono::Utc>,
) -> hms_domain::laboratory::LabOrderedDefinition {
    assert!(source.0 > 0);
    let captured_at = persisted.2.expect("writer records an actual capture time");
    assert!(captured_at >= before && captured_at <= after);
    let expected = hms_domain::laboratory::LabOrderedDefinition {
        state: hms_domain::laboratory::LabOrderedDefinitionState::Captured,
        catalog_version: Some(source.0.to_string()),
        captured_at: Some(captured_at),
        code: Some(source.1.clone()),
        name: Some(source.2.clone()),
        category: source.3.clone(),
        specimen_type: Some(source.4.clone()),
        result_unit: source.5.clone(),
    };
    let expected_persisted = (
        "captured".to_owned(),
        Some(source.0),
        Some(captured_at),
        Some(source.1.clone()),
        Some(source.2.clone()),
        source.3.clone(),
        Some(source.4.clone()),
        source.5.clone(),
    );
    assert!(
        persisted == &expected_persisted,
        "writer persists all eight source facts exactly"
    );
    assert!(
        actual == &expected,
        "production read exposes the persisted ordered definition"
    );
    assert_eq!(
        serde_json::to_value(actual)
            .expect("ordered definition serializes")
            .as_object()
            .expect("ordered definition is an object")
            .len(),
        8
    );
    expected
}

async fn writer_correct_current_source(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
    test_id: uuid::Uuid,
    source: &WriterSourceDefinition,
) {
    // Trusted fixture maintenance, following laboratory_ordered_definition.rs.
    // No public metadata editor exists, and no editor attribution is invented.
    let corrected: (i64, Option<uuid::Uuid>) = sqlx::query_as(
        r#"
        WITH point AS MATERIALIZED (SELECT clock_timestamp() AS at)
        UPDATE lab_tests
        SET name = 'Synthetic replacement current', specimen_type = 'plasma',
            category = 'Current only', result_unit = 'current-unit',
            version = version + 1, updated_at = point.at,
            catalog_changed_at = point.at, catalog_changed_by_user_id = NULL
        FROM point
        WHERE facility_id = $1 AND id = $2
        RETURNING version, catalog_changed_by_user_id
        "#,
    )
    .bind(facility_id)
    .bind(test_id)
    .fetch_one(pool)
    .await
    .expect("legitimate trusted current-definition correction succeeds");
    assert_eq!(corrected.0, source.0 + 1);
    assert!(corrected.1.is_none());
    let current = writer_source_definition(pool, facility_id, test_id).await;
    assert!(
        current
            == (
                source.0 + 1,
                source.1.clone(),
                "Synthetic replacement current".to_owned(),
                Some("Current only".to_owned()),
                "plasma".to_owned(),
                Some("current-unit".to_owned()),
            ),
        "the current source actually changes while permanent code/identity remain"
    );
}

async fn writer_reject_snapshot_rewrite(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
    order_id: uuid::Uuid,
    test_id: uuid::Uuid,
) {
    let error = sqlx::query(
        r#"
        UPDATE lab_order_tests binding SET definition_name = 'Forged writer snapshot'
        FROM lab_orders orders
        WHERE orders.id = binding.order_id AND orders.facility_id = $1
          AND binding.order_id = $2 AND binding.test_id = $3
        "#,
    )
    .bind(facility_id)
    .bind(order_id)
    .bind(test_id)
    .execute(pool)
    .await
    .expect_err("direct persisted snapshot rewriting must be refused");
    let database = error
        .as_database_error()
        .expect("intrinsic database refusal");
    assert!(
        database.code().as_deref() == Some("P0001")
            && database.message() == "laboratory_ordered_definition_immutable",
        "the intended snapshot immutability guard rejects the rewrite"
    );
}

async fn writer_billing_fingerprint(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
) -> Vec<(&'static str, i64, String)> {
    let mut state = Vec::new();
    let mut transaction = pool
        .begin()
        .await
        .expect("billing fingerprint transaction starts");
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *transaction)
        .await
        .expect("billing fingerprint is a coherent read-only snapshot");
    sqlx::query("SET LOCAL TIME ZONE 'UTC'")
        .execute(&mut *transaction)
        .await
        .expect("billing JSON timestamp rendering is deterministic");
    // These fixed table names are test code, never request input. Full-row JSON
    // stays inside PostgreSQL; only a count and SHA-256 digest can be reported.
    for table in ["invoices", "invoice_lines", "payments", "receipts"] {
        let sql = format!(
            r#"
            SELECT count(*)::bigint,
                   encode(sha256(convert_to(
                       COALESCE(jsonb_agg(to_jsonb(item) ORDER BY item.id), '[]'::jsonb)::text,
                       'UTF8')), 'hex')
            FROM {table} item WHERE item.facility_id = $1
            "#
        );
        let (count, digest): (i64, String) = sqlx::query_as(&sql)
            .bind(facility_id)
            .fetch_one(&mut *transaction)
            .await
            .expect("facility-wide billing count and full-row fingerprint load");
        assert!(
            count > 0,
            "preexisting paid billing fixture keeps {table} nonempty"
        );
        state.push((table, count, digest));
    }
    transaction
        .commit()
        .await
        .expect("read-only billing fingerprint completes");
    state
}

async fn seed_writer_billing(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
    patient_id: uuid::Uuid,
    owner_id: uuid::Uuid,
    admission_case_id: Option<uuid::Uuid>,
) {
    let services = hms_db::billing::list_service_catalog(
        pool,
        facility_id,
        None,
        100,
        hms_db::billing::ServiceCatalogFilters {
            is_active: Some(true),
            ..Default::default()
        },
    )
    .await
    .expect("real active billing service catalog loads");
    let service_price_id = services
        .iter()
        .find(|service| service.active && service.active_price_amount_minor.unwrap_or_default() > 0)
        .and_then(|service| service.active_price_id)
        .expect("active positive-priced service exists");
    let invoice = hms_db::billing::create_invoice(
        pool,
        hms_db::billing::NewInvoice {
            id: uuid::Uuid::new_v4(),
            facility_id,
            patient_id,
            encounter_id: None,
            visit_id: None,
            admission_case_id,
            service_price_id,
            quantity: 1,
            invoice_number: format!("INV-WRITER-{}", uuid::Uuid::new_v4()),
            source_type: None,
            source_id: None,
            is_auto_generated: false,
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("preexisting invoice and line are created through the real billing repository");
    assert!(invoice.gross_amount_minor > 0);
    let receipt_id = uuid::Uuid::new_v4();
    let payment = hms_db::billing::create_payment(
        pool,
        hms_db::billing::NewPayment {
            id: uuid::Uuid::new_v4(),
            facility_id,
            invoice_id: invoice.id,
            receipt_id,
            receipt_number: format!("RCT-WRITER-{}", uuid::Uuid::new_v4()),
            amount_minor: invoice.gross_amount_minor,
            method: hms_domain::billing::PaymentMethod::MobileMoney,
            cash_session_id: None,
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("preexisting payment and receipt are created through the real billing repository");
    let receipt = hms_db::billing::get_receipt_by_payment(pool, facility_id, payment.id)
        .await
        .expect("real receipt read succeeds")
        .expect("preexisting payment has a receipt");
    assert_eq!(receipt.id, receipt_id);
    assert_eq!(receipt.payment_id, payment.id);
    assert_eq!(receipt.invoice_id, invoice.id);
    assert_eq!(receipt.receipt_number, payment.receipt_number);
    assert_eq!(receipt.amount_minor, invoice.gross_amount_minor);
}
