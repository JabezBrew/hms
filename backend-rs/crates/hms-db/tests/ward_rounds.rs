use chrono::Utc;
use hms_db::patients::NewPatient;
use hms_db::ward::{NewAdmission, NewBed, NewWard, NewWardSection};
use hms_db::ward_rounds::{NewWardRound, NewWardRoundAction, WardRoundUpdate};
use hms_domain::clinical::PrescriptionStatus;
use hms_domain::laboratory::LabPriority;
use hms_domain::patients::Sex;
use hms_domain::ward::NursingTaskType;
use hms_domain::ward_rounds::{
    WardRoundActionStatus, WardRoundActionType, WardRoundDischargeRequestPayload,
    WardRoundLabOrderPayload, WardRoundNoteSections, WardRoundNursingTaskPayload,
    WardRoundPrescriptionPayload, WardRoundStatus,
};

#[tokio::test]
async fn chronicle_ward_round_timeline_keeps_exact_episode_and_local_evidence() {
    use hms_db::clinical::{
        patient_chronicle_startup_for_patient, patient_chronicle_timeline, ChronicleTimelineFilters,
    };
    use uuid::Uuid;

    let db = hms_db::test_support::TestDb::hospital().await.unwrap();
    let local = db
        .scenario("round-timeline-local")
        .admission_case_with_available_bed()
        .await
        .unwrap();
    let other = db
        .scenario("round-timeline-other")
        .admission_case_with_available_bed()
        .await
        .unwrap();
    let facility = db.facility_id();
    let patient = local.patient.id;
    let admission = local.admission.id;

    let visit = Uuid::new_v4();
    let linked_encounter = Uuid::new_v4();
    let other_encounter = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO visits(id,facility_id,patient_id,status) VALUES($1,$2,$3,'in_consultation')",
    )
    .bind(visit)
    .bind(facility)
    .bind(patient)
    .execute(db.pool())
    .await
    .unwrap();
    sqlx::query("INSERT INTO encounters(id,facility_id,patient_id,visit_id,encounter_type,status) VALUES ($1,$3,$4,$5,'inpatient','in_progress'),($2,$3,$4,$5,'outpatient','in_progress')")
        .bind(linked_encounter).bind(other_encounter).bind(facility).bind(patient).bind(visit)
        .execute(db.pool()).await.unwrap();
    sqlx::query("UPDATE admission_cases SET encounter_id=$2,visit_id=$3 WHERE id=$1")
        .bind(admission)
        .bind(linked_encounter)
        .bind(visit)
        .execute(db.pool())
        .await
        .unwrap();
    let unlinked_admission = Uuid::new_v4();
    sqlx::query("INSERT INTO admission_cases(id,facility_id,patient_id,ward_id,status) VALUES($1,$2,$3,$4,'discharged')")
        .bind(unlinked_admission).bind(facility).bind(patient).bind(local.ward.id)
        .execute(db.pool()).await.unwrap();

    // Historical rows can have valid individual foreign keys but mismatched ownership.
    let linked_round = Uuid::new_v4();
    let unlinked_round = Uuid::new_v4();
    let wrong_parent_round = Uuid::new_v4();
    for (round, case) in [
        (linked_round, admission),
        (unlinked_round, unlinked_admission),
        (wrong_parent_round, other.admission.id),
    ] {
        sqlx::query("INSERT INTO ward_rounds(id,facility_id,patient_id,admission_case_id,status,signed_at) VALUES($1,$2,$3,$4,'committed',clock_timestamp())")
            .bind(round).bind(facility).bind(patient).bind(case).execute(db.pool()).await.unwrap();
    }
    let local_artifact = Uuid::new_v4();
    for (child_patient, child_case, artifact, title) in [
        (patient, admission, local_artifact, "Local round action"),
        (
            other.patient.id,
            admission,
            Uuid::new_v4(),
            "Foreign patient action",
        ),
        (
            patient,
            unlinked_admission,
            Uuid::new_v4(),
            "Different admission action",
        ),
    ] {
        sqlx::query("INSERT INTO ward_round_actions(id,facility_id,ward_round_id,patient_id,admission_case_id,action_type,status,title) VALUES(gen_random_uuid(),$1,$2,$3,$4,'nursing_task','committed',$5)")
            .bind(facility).bind(linked_round).bind(child_patient).bind(child_case).bind(title)
            .execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO ward_round_artifact_links(id,facility_id,ward_round_id,patient_id,admission_case_id,resource_type,resource_id,title) VALUES(gen_random_uuid(),$1,$2,$3,$4,'nursing_task',$5,$6)")
            .bind(facility).bind(linked_round).bind(child_patient).bind(child_case).bind(artifact).bind(title)
            .execute(db.pool()).await.unwrap();
    }

    for selected in [None, Some(linked_encounter), Some(other_encounter)] {
        let filters = ChronicleTimelineFilters {
            entry_type: Some("ward_round".into()),
            encounter_id: selected,
            ..Default::default()
        };
        let startup = patient_chronicle_startup_for_patient(
            db.pool(),
            &local.patient,
            10,
            10,
            None,
            filters.clone(),
        )
        .await
        .unwrap();
        let paged = patient_chronicle_timeline(db.pool(), facility, patient, None, 10, filters)
            .await
            .unwrap();
        for rows in [&startup.timeline_entries, &paged] {
            assert!(rows
                .iter()
                .any(|row| row.entry_id == unlinked_round && row.encounter_id.is_none()));
            assert!(rows.iter().all(|row| row.entry_id != wrong_parent_round));
            let linked = rows.iter().find(|row| row.entry_id == linked_round);
            if selected == Some(other_encounter) {
                assert!(
                    linked.is_none(),
                    "the overlapping encounter cannot absorb another admission's round"
                );
                continue;
            }
            let linked = linked.expect("the exact admission's round is visible");
            assert_eq!(linked.encounter_id, Some(linked_encounter));
            assert_eq!(linked.data["action_counts"]["nursing_tasks"], 1);
            assert_eq!(
                linked.data["created_artifacts"],
                serde_json::json!([{
                    "resource_type": "nursing_task", "resource_id": local_artifact, "title": "Local round action"
                }])
            );
        }
    }
}

#[tokio::test]
async fn ward_round_commit_links_outputs_and_adds_safe_chronicle_parent_entry() {
    let db = hms_db::test_support::TestDb::hospital()
        .await
        .expect("test db provisions");
    let facility_id = db.facility_id();
    let owner_id = db.owner_user_id();
    let patient = hms_db::patients::create_patient(
        db.pool(),
        NewPatient {
            id: uuid::Uuid::new_v4(),
            facility_id,
            created_by_user_id: owner_id,
            request_id: None,
            patient_code: format!("WR-{}", uuid::Uuid::new_v4().simple()),
            first_name: "Ward".to_owned(),
            last_name: "Round".to_owned(),
            date_of_birth: chrono::NaiveDate::from_ymd_opt(1984, 1, 1)
                .expect("static test date is valid"),
            sex: Sex::Female,
            duplicate_override: None,
        },
    )
    .await
    .expect("patient creates");
    let ward = hms_db::ward::create_ward(
        db.pool(),
        NewWard {
            id: uuid::Uuid::new_v4(),
            facility_id,
            code: format!("WRD-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]),
            name: "Ward Round Test".to_owned(),
        },
    )
    .await
    .expect("ward creates");
    let section = hms_db::ward::create_ward_section(
        db.pool(),
        NewWardSection {
            id: uuid::Uuid::new_v4(),
            facility_id,
            ward_id: ward.id,
            code: "WR".to_owned(),
            name: "Ward Round Section".to_owned(),
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("section creates");
    let bed = hms_db::ward::create_bed(
        db.pool(),
        NewBed {
            id: uuid::Uuid::new_v4(),
            facility_id,
            ward_id: ward.id,
            section_id: Some(section.id),
            bed_code: "WR-1".to_owned(),
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("bed creates");
    let admission = hms_db::ward::admit_patient(
        db.pool(),
        NewAdmission {
            id: uuid::Uuid::new_v4(),
            facility_id,
            patient_id: patient.id,
            ward_id: ward.id,
            bed_id: Some(bed.id),
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("patient admits");
    let test_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM lab_tests WHERE facility_id = $1 ORDER BY created_at, id LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(db.pool())
    .await
    .expect("lab test exists");

    let source_definition = writer_source_definition(db.pool(), facility_id, test_id).await;
    seed_writer_billing(
        db.pool(),
        facility_id,
        patient.id,
        owner_id,
        Some(admission.admission_id),
    )
    .await;
    let billing_before = writer_billing_fingerprint(db.pool(), facility_id).await;

    let draft = hms_db::ward_rounds::create_ward_round(
        db.pool(),
        NewWardRound {
            id: uuid::Uuid::new_v4(),
            facility_id,
            patient_id: patient.id,
            admission_case_id: Some(admission.admission_id),
            note_sections: WardRoundNoteSections {
                interval_history: Some("Improving overnight.".to_owned()),
                examination: Some("Afebrile.".to_owned()),
                assessment: Some("Clinically stable.".to_owned()),
                plan: Some("Continue plan.".to_owned()),
                clinical_readiness_blockers: vec!["Await senior review".to_owned()],
            },
            rendered_note: Some("FULL PHI-SENSITIVE WARD ROUND NOTE".to_owned()),
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("round create succeeds")
    .expect("active admission exists");
    assert_eq!(draft.status, WardRoundStatus::Draft);

    let stale_update = hms_db::ward_rounds::update_ward_round(
        db.pool(),
        facility_id,
        patient.id,
        draft.id,
        draft.version + 10,
        WardRoundUpdate {
            note_sections: None,
            rendered_note: Some("stale".to_owned()),
        },
    )
    .await
    .expect("stale update query succeeds");
    assert!(stale_update.is_none());

    add_action(
        db.pool(),
        facility_id,
        patient.id,
        draft.id,
        WardRoundActionType::Prescription,
        "Amoxicillin",
        WardRoundPrescriptionPayload {
            prescription_id: None,
            medication_name: Some("Amoxicillin".to_owned()),
            dose: Some("500 mg".to_owned()),
            frequency: Some("TDS".to_owned()),
            status: Some(PrescriptionStatus::Active),
        },
        owner_id,
    )
    .await;
    add_action(
        db.pool(),
        facility_id,
        patient.id,
        draft.id,
        WardRoundActionType::LabOrder,
        "FBC",
        WardRoundLabOrderPayload {
            test_ids: vec![test_id],
            panel_ids: vec![],
            priority: Some(LabPriority::Urgent),
        },
        owner_id,
    )
    .await;
    add_action(
        db.pool(),
        facility_id,
        patient.id,
        draft.id,
        WardRoundActionType::NursingTask,
        "Ambulate patient",
        WardRoundNursingTaskPayload {
            title: "Ambulate patient".to_owned(),
            instruction: "Assist patient to sit out of bed twice today.".to_owned(),
            due_at: Utc::now(),
            task_type: Some(NursingTaskType::WardRound),
            assigned_to_user_id: None,
        },
        owner_id,
    )
    .await;
    let current = hms_db::ward_rounds::get_current_ward_round(db.pool(), facility_id, patient.id)
        .await
        .expect("current query succeeds")
        .expect("current draft exists");
    add_action(
        db.pool(),
        facility_id,
        patient.id,
        draft.id,
        WardRoundActionType::DischargeRequest,
        "Discharge readiness",
        WardRoundDischargeRequestPayload { requested: true },
        owner_id,
    )
    .await;
    let latest = hms_db::ward_rounds::get_ward_round(db.pool(), facility_id, patient.id, draft.id)
        .await
        .expect("round reload succeeds")
        .expect("round exists");

    let stale_commit = hms_db::ward_rounds::commit_ward_round(
        db.pool(),
        facility_id,
        patient.id,
        draft.id,
        current.version,
        owner_id,
    )
    .await;
    assert!(stale_commit.is_err());

    let capture_before: chrono::DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(db.pool())
        .await
        .expect("pre-publication database time loads");
    let committed = hms_db::ward_rounds::commit_ward_round(
        db.pool(),
        facility_id,
        patient.id,
        draft.id,
        latest.version,
        owner_id,
    )
    .await
    .expect("commit succeeds")
    .expect("committed round exists");
    let capture_after: chrono::DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(db.pool())
        .await
        .expect("post-publication database time loads");
    assert_eq!(committed.status, WardRoundStatus::Committed);
    assert!(committed.signed_at.is_some());
    assert_eq!(committed.artifacts.len(), 4);
    assert!(committed
        .actions
        .iter()
        .all(|action| action.status == WardRoundActionStatus::Committed));
    assert!(committed
        .actions
        .iter()
        .all(|action| action.committed_resource_id.is_some()));

    let lab_order_id = committed
        .artifacts
        .iter()
        .find(|artifact| artifact.resource_type == "lab_order")
        .expect("real committed Ward artifact identifies the created lab order")
        .resource_id;
    let lab_order = hms_db::laboratory::get_order_by_id(db.pool(), facility_id, lab_order_id)
        .await
        .expect("Ward-created order reads through the production repository")
        .expect("Ward-created order exists");
    assert_eq!(lab_order.order_tests.len(), 1);
    assert_eq!(lab_order.order_tests[0].test.id, test_id);
    let persisted_definition =
        writer_persisted_definition(db.pool(), facility_id, lab_order_id, test_id).await;
    let ordered_definition = assert_writer_definition(
        &lab_order.order_tests[0].test.ordered_definition,
        &source_definition,
        &persisted_definition,
        capture_before,
        capture_after,
    );
    assert_eq!(
        writer_billing_fingerprint(db.pool(), facility_id).await,
        billing_before
    );

    writer_correct_current_source(db.pool(), facility_id, test_id, &source_definition).await;
    assert!(
        writer_persisted_definition(db.pool(), facility_id, lab_order_id, test_id).await
            == persisted_definition,
        "trusted current correction retains the full historical tuple"
    );
    assert_eq!(
        writer_billing_fingerprint(db.pool(), facility_id).await,
        billing_before
    );
    writer_reject_snapshot_rewrite(db.pool(), facility_id, lab_order_id, test_id).await;
    assert!(
        writer_persisted_definition(db.pool(), facility_id, lab_order_id, test_id).await
            == persisted_definition,
        "refused direct rewrite retains all eight historical fields"
    );
    assert_eq!(
        writer_billing_fingerprint(db.pool(), facility_id).await,
        billing_before
    );

    let nursing_instruction = sqlx::query_scalar::<_, Option<String>>(
        "SELECT instruction FROM nursing_tasks WHERE facility_id = $1 AND patient_id = $2",
    )
    .bind(facility_id)
    .bind(patient.id)
    .fetch_one(db.pool())
    .await
    .expect("nursing task exists");
    assert_eq!(
        nursing_instruction.as_deref(),
        Some("Assist patient to sit out of bed twice today.")
    );

    let timeline = hms_db::clinical::patient_chronicle_timeline(
        db.pool(),
        facility_id,
        patient.id,
        None,
        10,
        hms_db::clinical::ChronicleTimelineFilters {
            entry_type: Some("ward_round".to_owned()),
            search: None,
            encounter_id: None,
        },
    )
    .await
    .expect("timeline loads");
    let entry = timeline
        .iter()
        .find(|entry| entry.entry_id == committed.id)
        .expect("committed round appears in timeline");
    assert_eq!(entry.entry_type, "ward_round");
    assert!(entry.data.get("created_artifacts").is_some());
    assert!(entry.data.get("action_counts").is_some());
    assert!(entry.data.get("rendered_note").is_none());

    let specimen = hms_db::laboratory::create_specimen(
        db.pool(),
        hms_db::laboratory::NewSpecimen {
            id: uuid::Uuid::new_v4(),
            facility_id,
            order_id: lab_order_id,
            patient_id: patient.id,
            specimen_type: "blood".to_owned(),
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("Ward order collection uses the production repository");
    let result = hms_db::laboratory::create_result(
        db.pool(),
        hms_db::laboratory::NewLabResult {
            id: uuid::Uuid::new_v4(),
            facility_id,
            specimen_id: specimen.id,
            order_id: lab_order_id,
            patient_id: patient.id,
            test_id,
            value: "synthetic result".to_owned(),
            unit: Some("actual entered unit".to_owned()),
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("Ward order result uses the production repository after source correction");
    assert!(result.ordered_definition == ordered_definition);
    assert_eq!(result.unit.as_deref(), Some("actual entered unit"));
    let read_result = hms_db::laboratory::get_result_by_id(db.pool(), facility_id, result.id)
        .await
        .expect("later result read succeeds")
        .expect("result exists");
    assert!(read_result.ordered_definition == ordered_definition);
    let read_order = hms_db::laboratory::get_order_by_id(db.pool(), facility_id, lab_order_id)
        .await
        .expect("later order read succeeds")
        .expect("order exists");
    assert!(read_order.order_tests[0].test.ordered_definition == ordered_definition);
    assert!(
        writer_persisted_definition(db.pool(), facility_id, lab_order_id, test_id).await
            == persisted_definition,
        "later result creation and clinical reads retain the historical tuple"
    );
    assert_eq!(
        writer_billing_fingerprint(db.pool(), facility_id).await,
        billing_before
    );
}

async fn add_action<T: serde::Serialize>(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
    patient_id: uuid::Uuid,
    ward_round_id: uuid::Uuid,
    action_type: WardRoundActionType,
    title: &str,
    payload: T,
    actor_user_id: uuid::Uuid,
) {
    hms_db::ward_rounds::create_ward_round_action(
        pool,
        NewWardRoundAction {
            id: uuid::Uuid::new_v4(),
            facility_id,
            patient_id,
            ward_round_id,
            action_type,
            title: Some(title.to_owned()),
            instruction: None,
            payload: serde_json::to_value(payload).expect("payload serializes"),
            actor_user_id,
        },
    )
    .await
    .expect("action create query succeeds")
    .expect("round exists");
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
