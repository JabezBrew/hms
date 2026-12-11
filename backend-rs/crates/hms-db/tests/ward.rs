use chrono::TimeZone;
use hms_db::care::{NewEncounter, NewVisit};
use hms_db::test_support::TestDatabase;
use hms_db::ward::{
    AdmissionContext, BedUpdate, NewAdmissionCase, NewBed, NewFluidBalanceEntry,
    NewMonitoringEvent, NewNursingAlert, NewNursingTask, NewPatientVitals, NewWard, NewWardSection,
    NewWardStockRequest, WardSectionUpdate, WardUpdate,
};
use hms_domain::care::EncounterType;
use hms_domain::deployment::DeploymentProfile;
use hms_domain::ward::{
    AdmissionStatus, BedStatus, DischargeBlockerKind, DischargeBlockerStatus, DischargeStatus,
    MonitoringEventKind, NursingAlertSeverity, NursingAlertStatus, NursingTaskStatus,
    NursingTaskType, WardBoardSort, WardStatus, WardStockRequestStatus,
};

// These scenarios deliberately model exact evidence already present at the schema cutover.
async fn retain_pre_governance_summary_fixture(pool: &sqlx::PgPool, discharge_id: uuid::Uuid) {
    let mut tx = pool.begin().await.expect("begin historical fixture");
    sqlx::query("ALTER TABLE legacy_medical_discharge_summary_evidence DISABLE TRIGGER legacy_medical_discharge_summary_evidence_immutable")
        .execute(&mut *tx).await.expect("unlock isolated historical fixture");
    let retained = sqlx::query(
        "INSERT INTO legacy_medical_discharge_summary_evidence
         SELECT d.facility_id,d.id,d.admission_case_id,d.patient_id,COALESCE(d.encounter_id,a.encounter_id),
                COALESCE(d.visit_id,a.visit_id),max(n.updated_at)
         FROM discharge_cases d JOIN admission_cases a ON a.id=d.admission_case_id
         JOIN clinical_notes n ON n.facility_id=d.facility_id AND n.patient_id=d.patient_id
           AND n.encounter_id=COALESCE(d.encounter_id,a.encounter_id)
           AND n.note_type='doctor_note' AND lower(n.title)='discharge summary' AND n.status='signed'
         WHERE d.id=$1
         GROUP BY d.id,a.id")
        .bind(discharge_id).execute(&mut *tx).await.expect("retain exact historic evidence");
    assert_eq!(retained.rows_affected(), 1);
    sqlx::query("ALTER TABLE legacy_medical_discharge_summary_evidence ENABLE TRIGGER legacy_medical_discharge_summary_evidence_immutable")
        .execute(&mut *tx).await.expect("restore historical evidence protection");
    tx.commit()
        .await
        .expect("commit simulated cutover evidence");
}

#[tokio::test]
async fn ward_detail_sections_and_beds_are_bounded_and_facility_scoped() {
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
    let created_ward = hms_db::ward::create_ward(
        &pool,
        NewWard {
            id: uuid::Uuid::new_v4(),
            facility_id,
            code: "TEST-WARD".to_owned(),
            name: "Test Ward".to_owned(),
        },
    )
    .await
    .expect("ward create succeeds");
    assert_eq!(created_ward.code, "TEST-WARD");
    assert_eq!(created_ward.name, "Test Ward");
    assert_eq!(created_ward.status, WardStatus::Active);
    assert_eq!(created_ward.active_bed_count, 0);
    assert_eq!(created_ward.available_bed_count, 0);
    assert_eq!(created_ward.occupied_bed_count, 0);
    assert_eq!(created_ward.reserved_bed_count, 0);
    assert_eq!(created_ward.cleaning_bed_count, 0);
    assert!(
        hms_db::ward::get_ward(&pool, uuid::Uuid::new_v4(), created_ward.id)
            .await
            .expect("cross-facility created ward lookup succeeds")
            .is_none()
    );
    let updated_ward = hms_db::ward::update_ward(
        &pool,
        facility_id,
        created_ward.id,
        WardUpdate {
            code: Some("TEST-WARD-RENAMED".to_owned()),
            name: Some("Renamed Test Ward".to_owned()),
            status: Some(WardStatus::Inactive),
        },
    )
    .await
    .expect("ward update succeeds")
    .expect("ward update returns row");
    assert_eq!(updated_ward.code, "TEST-WARD-RENAMED");
    assert_eq!(updated_ward.name, "Renamed Test Ward");
    assert_eq!(updated_ward.status, WardStatus::Inactive);
    assert!(hms_db::ward::update_ward(
        &pool,
        uuid::Uuid::new_v4(),
        created_ward.id,
        WardUpdate {
            code: Some("CROSS-FACILITY".to_owned()),
            name: Some("Cross Facility".to_owned()),
            status: Some(WardStatus::Active),
        },
    )
    .await
    .expect("cross-facility ward update succeeds")
    .is_none());

    let ward_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM wards WHERE facility_id = $1 ORDER BY created_at, id LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("ward exists");

    let ward = hms_db::ward::get_ward(&pool, facility_id, ward_id)
        .await
        .expect("ward lookup succeeds")
        .expect("ward exists");
    assert_eq!(ward.id, ward_id);
    assert_eq!(ward.status, WardStatus::Active);

    let section = hms_db::ward::create_ward_section(
        &pool,
        NewWardSection {
            id: uuid::Uuid::new_v4(),
            facility_id,
            ward_id,
            code: "EAST".to_owned(),
            name: "East Section".to_owned(),
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("section create succeeds");
    let bed = hms_db::ward::create_bed(
        &pool,
        NewBed {
            id: uuid::Uuid::new_v4(),
            facility_id,
            ward_id,
            section_id: Some(section.id),
            bed_code: "E-99".to_owned(),
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("bed create succeeds");
    assert_eq!(bed.status, BedStatus::Available);
    let updated_bed = hms_db::ward::update_bed(
        &pool,
        facility_id,
        bed.id,
        BedUpdate {
            section_id: Some(section.id),
            bed_code: Some("E-100".to_owned()),
            status: Some(BedStatus::Cleaning),
        },
    )
    .await
    .expect("bed update succeeds")
    .expect("bed update returns row");
    assert_eq!(updated_bed.bed_code, "E-100");
    assert_eq!(updated_bed.status, BedStatus::Cleaning);
    assert_eq!(updated_bed.section_id, Some(section.id));
    assert!(hms_db::ward::update_bed(
        &pool,
        uuid::Uuid::new_v4(),
        bed.id,
        BedUpdate {
            section_id: Some(section.id),
            bed_code: Some("CROSS-FACILITY".to_owned()),
            status: Some(BedStatus::Available),
        },
    )
    .await
    .expect("cross-facility bed update succeeds")
    .is_none());
    let updated_section = hms_db::ward::update_ward_section(
        &pool,
        facility_id,
        section.id,
        WardSectionUpdate {
            code: Some("EAST-RENAMED".to_owned()),
            name: Some("Renamed East Section".to_owned()),
            status: Some(WardStatus::Inactive),
        },
    )
    .await
    .expect("section update succeeds")
    .expect("section update returns row");
    assert_eq!(updated_section.code, "EAST-RENAMED");
    assert_eq!(updated_section.name, "Renamed East Section");
    assert_eq!(updated_section.status, WardStatus::Inactive);
    assert!(hms_db::ward::update_ward_section(
        &pool,
        uuid::Uuid::new_v4(),
        section.id,
        WardSectionUpdate {
            code: Some("CROSS-FACILITY".to_owned()),
            name: Some("Cross Facility".to_owned()),
            status: Some(WardStatus::Active),
        },
    )
    .await
    .expect("cross-facility section update succeeds")
    .is_none());

    let beds = hms_db::ward::list_ward_beds(&pool, facility_id, ward_id, None, 25)
        .await
        .expect("bounded bed lookup succeeds");
    assert!(beds.iter().all(|bed| bed.ward_id == ward_id));
    assert!(beds.iter().any(|candidate| candidate.id == bed.id));

    let ward_after_bed_update = hms_db::ward::get_ward(&pool, facility_id, ward_id)
        .await
        .expect("ward lookup after bed update succeeds")
        .expect("ward exists after bed update");
    assert_eq!(
        ward_after_bed_update.active_bed_count,
        ward.active_bed_count + 1
    );
    assert_eq!(
        ward_after_bed_update.available_bed_count,
        ward.available_bed_count
    );
    assert_eq!(
        ward_after_bed_update.occupied_bed_count,
        ward.occupied_bed_count
    );
    assert_eq!(
        ward_after_bed_update.reserved_bed_count,
        ward.reserved_bed_count
    );
    assert_eq!(
        ward_after_bed_update.cleaning_bed_count,
        ward.cleaning_bed_count + 1
    );

    let sections = hms_db::ward::list_ward_sections(&pool, facility_id, ward_id, None, 25)
        .await
        .expect("section lookup succeeds");
    let created_section = sections
        .iter()
        .find(|candidate| candidate.id == section.id)
        .expect("created section is listed");
    assert_eq!(created_section.active_bed_count, 1);
    assert_eq!(created_section.available_bed_count, 0);
    assert_eq!(created_section.occupied_bed_count, 0);
    assert_eq!(created_section.reserved_bed_count, 0);
    assert_eq!(created_section.cleaning_bed_count, 1);

    assert!(hms_db::ward::get_ward(&pool, uuid::Uuid::new_v4(), ward_id)
        .await
        .expect("cross-facility ward lookup succeeds")
        .is_none());
    assert!(
        hms_db::ward::list_ward_beds(&pool, uuid::Uuid::new_v4(), ward_id, None, 25)
            .await
            .expect("cross-facility bed lookup succeeds")
            .is_empty()
    );
}

fn blocker(
    discharge: &hms_domain::ward::DischargeCaseListItem,
    kind: DischargeBlockerKind,
) -> &hms_domain::ward::DischargeBlocker {
    discharge
        .blockers
        .iter()
        .find(|blocker| blocker.blocker_type == kind)
        .expect("expected blocker exists")
}

async fn insert_dispensed_pharmacy_fulfillment(
    pool: &hms_db::PgPool,
    facility_id: uuid::Uuid,
    patient_id: uuid::Uuid,
    admission_case_id: uuid::Uuid,
    encounter_id: uuid::Uuid,
    visit_id: uuid::Uuid,
    actor_user_id: uuid::Uuid,
    label: &str,
) -> uuid::Uuid {
    let prescription_id = uuid::Uuid::new_v4();
    let course_id = uuid::Uuid::new_v4();
    let fulfillment_id = uuid::Uuid::new_v4();
    sqlx::query(
        r#"
        INSERT INTO prescriptions (
            id, facility_id, patient_id, encounter_id, visit_id, medication_name, dose,
            frequency, status, prescribed_at, created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, '500 mg', 'twice daily', 'active', now(), $7)
        "#,
    )
    .bind(prescription_id)
    .bind(facility_id)
    .bind(patient_id)
    .bind(encounter_id)
    .bind(visit_id)
    .bind(format!("{label} discharge medicine"))
    .bind(actor_user_id)
    .execute(pool)
    .await
    .expect("prescription inserts");

    sqlx::query(
        r#"
        INSERT INTO medication_courses (
            id, facility_id, patient_id, admission_case_id, prescription_id, medication_name,
            dose, route, frequency, first_dose_at, interval_minutes, generation_window_start,
            generation_window_end, status, created_by_user_id
        )
        VALUES (
            $1, $2, $3, $4, $5, $6, '500 mg', 'oral', 'twice daily', now(), 720,
            now(), now() + interval '1 day', 'active', $7
        )
        "#,
    )
    .bind(course_id)
    .bind(facility_id)
    .bind(patient_id)
    .bind(admission_case_id)
    .bind(prescription_id)
    .bind(format!("{label} discharge medicine"))
    .bind(actor_user_id)
    .execute(pool)
    .await
    .expect("medication course inserts");

    sqlx::query(
        r#"
        INSERT INTO pharmacy_fulfillments (
            id, facility_id, patient_id, admission_case_id, prescription_id,
            medication_course_id, status, medication_name, dose, route, frequency,
            coverage_start, coverage_end, requested_dose_count, dispensed_dose_count,
            created_by_user_id, dispensed_by_user_id, dispensed_at
        )
        VALUES (
            $1, $2, $3, $4, $5, $6, 'dispensed', $7, '500 mg', 'oral', 'twice daily',
            now(), now() + interval '1 day', 1, 1, $8, $8, now()
        )
        "#,
    )
    .bind(fulfillment_id)
    .bind(facility_id)
    .bind(patient_id)
    .bind(admission_case_id)
    .bind(prescription_id)
    .bind(course_id)
    .bind(format!("{label} discharge medicine"))
    .bind(actor_user_id)
    .execute(pool)
    .await
    .expect("pharmacy fulfillment inserts");

    fulfillment_id
}

#[tokio::test]
async fn ward_list_search_filters_server_side_and_stays_facility_scoped() {
    let (_database, pool) = TestDatabase::provisioned(DeploymentProfile::Hospital)
        .await
        .expect("hospital fixture is available");

    let facility_id = hms_db::facilities::facility_id_by_code(&pool, "HMS")
        .await
        .expect("facility query succeeds")
        .expect("facility exists");

    let cardiology = hms_db::ward::create_ward(
        &pool,
        NewWard {
            id: uuid::Uuid::new_v4(),
            facility_id,
            code: "CARDIO".to_owned(),
            name: "Cardiology North".to_owned(),
        },
    )
    .await
    .expect("cardiology ward create succeeds");
    hms_db::ward::create_ward(
        &pool,
        NewWard {
            id: uuid::Uuid::new_v4(),
            facility_id,
            code: "SURG".to_owned(),
            name: "Surgical Overflow".to_owned(),
        },
    )
    .await
    .expect("surgical ward create succeeds");
    let rows = hms_db::ward::list_wards(&pool, facility_id, None, 25, Some("cardio"))
        .await
        .expect("ward search succeeds");

    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, cardiology.id);
    assert_eq!(rows[0].code, "CARDIO");

    let cross_facility_rows =
        hms_db::ward::list_wards(&pool, uuid::Uuid::new_v4(), None, 25, Some("cardio"))
            .await
            .expect("cross-facility ward search succeeds");
    assert!(cross_facility_rows.is_empty());

    let wildcard_rows = hms_db::ward::list_wards(&pool, facility_id, None, 25, Some("%"))
        .await
        .expect("wildcard ward search succeeds");
    assert!(wildcard_rows.is_empty());
}

#[tokio::test]
async fn ward_analytics_preserves_unknown_imported_attribution_and_facility_scope() {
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
    let patient_ids = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM patients WHERE facility_id = $1 ORDER BY created_at, id LIMIT 2",
    )
    .bind(facility_id)
    .fetch_all(&pool)
    .await
    .expect("patients exist");

    let ward = hms_db::ward::create_ward(
        &pool,
        NewWard {
            id: uuid::Uuid::new_v4(),
            facility_id,
            code: "ANALYTICS".to_owned(),
            name: "Analytics Ward".to_owned(),
        },
    )
    .await
    .expect("ward create succeeds");
    let bed_a = hms_db::ward::create_bed(
        &pool,
        NewBed {
            id: uuid::Uuid::new_v4(),
            facility_id,
            ward_id: ward.id,
            section_id: None,
            bed_code: "A-1".to_owned(),
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("first bed create succeeds");
    let bed_b = hms_db::ward::create_bed(
        &pool,
        NewBed {
            id: uuid::Uuid::new_v4(),
            facility_id,
            ward_id: ward.id,
            section_id: None,
            bed_code: "A-2".to_owned(),
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("second bed create succeeds");
    hms_db::ward::update_bed(
        &pool,
        facility_id,
        bed_b.id,
        BedUpdate {
            section_id: None,
            bed_code: None,
            status: Some(BedStatus::Occupied),
        },
    )
    .await
    .expect("occupied bed update succeeds");

    let start = chrono::Utc.with_ymd_and_hms(2026, 6, 1, 0, 0, 0).unwrap();
    let end = chrono::Utc.with_ymd_and_hms(2026, 6, 4, 0, 0, 0).unwrap();
    sqlx::query(
        r#"
        INSERT INTO admission_cases (
            id,
            facility_id,
            patient_id,
            ward_id,
            bed_id,
            status,
            admitted_at,
            discharged_at,
            attending_user_id,
            created_by_user_id
        )
        VALUES
            ($1, $2, $3, $4, $5, 'discharged', $6, $7, $8, $8),
            ($9, $2, $10, $4, $11, 'admitted', $12, NULL, $8, $8)
        "#,
    )
    .bind(uuid::Uuid::new_v4())
    .bind(facility_id)
    .bind(patient_ids[0])
    .bind(ward.id)
    .bind(bed_a.id)
    .bind(start)
    .bind(chrono::Utc.with_ymd_and_hms(2026, 6, 3, 0, 0, 0).unwrap())
    .bind(owner_id)
    .bind(uuid::Uuid::new_v4())
    .bind(patient_ids[1])
    .bind(bed_b.id)
    .bind(chrono::Utc.with_ymd_and_hms(2026, 6, 2, 0, 0, 0).unwrap())
    .execute(&pool)
    .await
    .expect("admission fixtures insert");

    let analytics = hms_db::ward::ward_analytics(&pool, facility_id, Some(ward.id), start, end)
        .await
        .expect("analytics query succeeds");

    assert_eq!(analytics.meta.mode, "rust_v2_aggregates");
    assert_eq!(analytics.meta.placement_attribution, "partial");
    assert_eq!(analytics.occupancy_trends.len(), 3);
    // Imported episode dates cannot reconstruct the original ward/bed timeline.
    assert!(analytics
        .occupancy_trends
        .iter()
        .all(|point| point.occupied_bed_days == 0.0 && point.occupancy_rate == Some(0.0)));
    let utilization = analytics
        .ward_utilization
        .iter()
        .find(|metric| metric.ward_id == ward.id)
        .expect("ward utilization metric exists");
    assert_eq!(utilization.total_beds, 2);
    assert_eq!(utilization.occupied_beds_count, 1);
    assert_eq!(utilization.bed_days, 0.0);
    assert_eq!(utilization.turnover_rate, None);
    assert_eq!(utilization.avg_los, None);
    let admissions = analytics
        .admissions_by_ward
        .iter()
        .find(|metric| metric.ward_id == ward.id)
        .expect("admission metric exists");
    assert_eq!(admissions.admissions, None);
    assert_eq!(admissions.discharges, None);
    assert_eq!(admissions.transfers, Some(0));
    assert!(analytics
        .length_of_stay
        .iter()
        .all(|bucket| bucket.count.is_none() && bucket.percentage.is_none()));
    let canonical = hms_db::ward::ward_analytics(&pool, facility_id, None, start, end)
        .await
        .expect("canonical episode query succeeds");
    let totals = canonical
        .facility_episode_totals
        .expect("unfiltered facility totals exist");
    assert_eq!((totals.admissions, totals.discharges), (Some(2), Some(1)));
    assert_eq!(
        canonical
            .length_of_stay
            .iter()
            .find(|bucket| bucket.range == "0-2 days")
            .unwrap()
            .count,
        Some(1)
    );

    let cross_facility =
        hms_db::ward::ward_analytics(&pool, uuid::Uuid::new_v4(), Some(ward.id), start, end)
            .await
            .expect("cross-facility analytics query succeeds");
    assert!(cross_facility.ward_utilization.is_empty());
    assert!(cross_facility.admissions_by_ward.is_empty());
}

#[tokio::test]
async fn admission_case_reserve_activate_cancel_transitions_are_facility_scoped() {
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
    let ward_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM wards WHERE facility_id = $1 ORDER BY created_at, id LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("ward exists");
    let patient_ids = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM patients WHERE facility_id = $1 ORDER BY created_at, id LIMIT 2",
    )
    .bind(facility_id)
    .fetch_all(&pool)
    .await
    .expect("patients exist");

    let visit = hms_db::care::check_in_visit(
        &pool,
        NewVisit {
            id: uuid::Uuid::new_v4(),
            facility_id,
            patient_id: patient_ids[0],
            appointment_id: None,
            clinic_id: None,
            created_by_user_id: owner_id,
        },
    )
    .await
    .expect("visit creates");
    let encounter = hms_db::care::create_encounter(
        &pool,
        NewEncounter {
            id: uuid::Uuid::new_v4(),
            facility_id,
            patient_id: patient_ids[0],
            visit_id: Some(visit.id),
            encounter_type: EncounterType::Outpatient,
            created_by_user_id: owner_id,
        },
    )
    .await
    .expect("encounter creates");

    let admission_case = hms_db::ward::create_admission_case(
        &pool,
        NewAdmissionCase {
            id: uuid::Uuid::new_v4(),
            facility_id,
            patient_id: patient_ids[0],
            ward_id,
            encounter_id: Some(encounter.id),
            visit_id: Some(visit.id),
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("admission case is created");
    assert_eq!(admission_case.status, AdmissionStatus::ReadyForActivation);
    assert_eq!(admission_case.encounter_id, Some(encounter.id));
    assert_eq!(admission_case.visit_id, Some(visit.id));
    assert!(admission_case.bed_id.is_none());

    let reserved =
        hms_db::ward::reserve_admission_bed(&pool, facility_id, admission_case.id, None, owner_id)
            .await
            .expect("bed reservation query succeeds")
            .expect("bed is reserved");
    assert_eq!(reserved.status, AdmissionStatus::ReadyForActivation);
    assert!(reserved.bed_id.is_some());

    let activated =
        hms_db::ward::activate_admission_case(&pool, facility_id, admission_case.id, owner_id)
            .await
            .expect("activation query succeeds")
            .expect("case is activated");
    assert_eq!(activated.status, AdmissionStatus::Admitted);
    let occupied_status = sqlx::query_scalar::<_, String>("SELECT status FROM beds WHERE id = $1")
        .bind(activated.bed_id.expect("activated case has bed"))
        .fetch_one(&pool)
        .await
        .expect("bed status loads");
    assert_eq!(occupied_status, "occupied");

    let discharge = hms_db::ward::request_discharge(
        &pool,
        uuid::Uuid::new_v4(),
        facility_id,
        &AdmissionContext {
            id: activated.id,
            patient_id: activated.patient_id,
            ward_id: activated.ward_id,
            bed_id: activated.bed_id,
            encounter_id: activated.encounter_id,
            visit_id: activated.visit_id,
        },
        None,
        None,
        owner_id,
    )
    .await
    .expect("discharge request succeeds");
    assert_eq!(discharge.status, DischargeStatus::Requested);
    assert_eq!(discharge.encounter_id, Some(encounter.id));
    assert_eq!(discharge.visit_id, Some(visit.id));

    let cancelled_discharge =
        hms_db::ward::cancel_discharge(&pool, facility_id, discharge.id, owner_id)
            .await
            .expect("discharge cancel query succeeds")
            .expect("discharge is cancelled");
    assert_eq!(cancelled_discharge.status, DischargeStatus::Cancelled);
    let admission_status_after_cancel =
        sqlx::query_scalar::<_, String>("SELECT status FROM admission_cases WHERE id = $1")
            .bind(activated.id)
            .fetch_one(&pool)
            .await
            .expect("admission status loads");
    assert_eq!(admission_status_after_cancel, "admitted");
    let bed_status_after_cancel =
        sqlx::query_scalar::<_, String>("SELECT status FROM beds WHERE id = $1")
            .bind(activated.bed_id.expect("activated case has bed"))
            .fetch_one(&pool)
            .await
            .expect("bed status after discharge cancel loads");
    assert_eq!(bed_status_after_cancel, "occupied");

    let cancellable = hms_db::ward::create_admission_case(
        &pool,
        NewAdmissionCase {
            id: uuid::Uuid::new_v4(),
            facility_id,
            patient_id: patient_ids[1],
            ward_id,
            encounter_id: None,
            visit_id: None,
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("cancellable admission case is created");
    let cancelled =
        hms_db::ward::cancel_admission_case(&pool, facility_id, cancellable.id, owner_id)
            .await
            .expect("cancel query succeeds")
            .expect("case is cancelled");
    assert_eq!(cancelled.status, AdmissionStatus::Cancelled);

    assert!(
        hms_db::ward::list_admission_cases(&pool, uuid::Uuid::new_v4(), None, 25)
            .await
            .expect("cross-facility admission list succeeds")
            .is_empty()
    );
}

#[tokio::test]
async fn discharge_blockers_are_source_driven_and_holdable_per_blocker() {
    let db = hms_db::test_support::TestDb::hospital()
        .await
        .expect("test database is available");
    let scenario = db
        .scenario("discharge-blockers")
        .admission_case_with_available_bed()
        .await
        .expect("admission scenario builds");
    let visit = hms_db::care::check_in_visit(
        db.pool(),
        NewVisit {
            id: uuid::Uuid::new_v4(),
            facility_id: db.facility_id(),
            patient_id: scenario.patient.id,
            appointment_id: None,
            clinic_id: None,
            created_by_user_id: db.owner_user_id(),
        },
    )
    .await
    .expect("visit creates");
    let encounter = hms_db::care::create_encounter(
        db.pool(),
        NewEncounter {
            id: uuid::Uuid::new_v4(),
            facility_id: db.facility_id(),
            patient_id: scenario.patient.id,
            visit_id: Some(visit.id),
            encounter_type: EncounterType::Outpatient,
            created_by_user_id: db.owner_user_id(),
        },
    )
    .await
    .expect("encounter creates");
    sqlx::query("UPDATE admission_cases SET encounter_id = $1, visit_id = $2 WHERE id = $3")
        .bind(encounter.id)
        .bind(visit.id)
        .bind(scenario.admission.id)
        .execute(db.pool())
        .await
        .expect("admission context updates");
    let admission = hms_db::ward::activate_admission_case(
        db.pool(),
        db.facility_id(),
        scenario.admission.id,
        db.owner_user_id(),
    )
    .await
    .expect("activation query succeeds")
    .expect("admission activates");

    let discharge = hms_db::ward::request_discharge(
        db.pool(),
        uuid::Uuid::new_v4(),
        db.facility_id(),
        &AdmissionContext {
            id: admission.id,
            patient_id: admission.patient_id,
            ward_id: admission.ward_id,
            bed_id: admission.bed_id,
            encounter_id: admission.encounter_id,
            visit_id: admission.visit_id,
        },
        None,
        None,
        db.owner_user_id(),
    )
    .await
    .expect("discharge request succeeds");

    let summary = blocker(&discharge, DischargeBlockerKind::DischargeSummary);
    let nursing = blocker(&discharge, DischargeBlockerKind::NursingRelease);
    let billing = blocker(&discharge, DischargeBlockerKind::BillingClearance);
    assert_eq!(summary.status, DischargeBlockerStatus::Pending);
    assert_eq!(nursing.status, DischargeBlockerStatus::Pending);
    assert_eq!(billing.status, DischargeBlockerStatus::Completed);
    assert!(
        hms_db::ward::complete_discharge(db.pool(), db.facility_id(), discharge.id)
            .await
            .expect_err("open source blockers prevent final discharge")
            .to_string()
            .contains("discharge blockers")
    );

    sqlx::query("UPDATE discharge_cases SET pharmacy_required = true WHERE id = $1")
        .bind(discharge.id)
        .execute(db.pool())
        .await
        .expect("pharmacy requirement updates");
    let pharmacy_required =
        hms_db::ward::get_discharge_case(db.pool(), db.facility_id(), discharge.id)
            .await
            .expect("pharmacy-required discharge reload succeeds")
            .expect("pharmacy-required discharge exists");
    assert_eq!(
        blocker(&pharmacy_required, DischargeBlockerKind::PharmacyClearance).status,
        DischargeBlockerStatus::Pending
    );
    hms_db::ward::hold_discharge_blocker(
        db.pool(),
        db.facility_id(),
        discharge.id,
        DischargeBlockerKind::PharmacyClearance,
        "Take-home medicines are being packed".to_owned(),
        db.owner_user_id(),
    )
    .await
    .expect("pharmacy blocker hold succeeds");
    let held_pharmacy = hms_db::ward::get_discharge_case(db.pool(), db.facility_id(), discharge.id)
        .await
        .expect("held pharmacy discharge reload succeeds")
        .expect("held pharmacy discharge exists");
    let held_pharmacy = blocker(&held_pharmacy, DischargeBlockerKind::PharmacyClearance);
    assert_eq!(held_pharmacy.status, DischargeBlockerStatus::Held);
    assert_eq!(
        held_pharmacy.hold_reason.as_deref(),
        Some("Take-home medicines are being packed")
    );

    sqlx::query(
        r#"
        INSERT INTO clinical_notes (
            id, facility_id, patient_id, encounter_id, note_type, title, body, status,
            created_by_user_id
        )
        VALUES (
            $1, $2, $3, $4, 'doctor_note', 'Discharge summary',
            'Stable for discharge.', 'signed', $5
        )
        "#,
    )
    .bind(uuid::Uuid::new_v4())
    .bind(db.facility_id())
    .bind(admission.patient_id)
    .bind(encounter.id)
    .bind(db.owner_user_id())
    .execute(db.pool())
    .await
    .expect("signed discharge summary inserts");
    retain_pre_governance_summary_fixture(db.pool(), discharge.id).await;

    let invoice_id = uuid::Uuid::new_v4();
    sqlx::query(
        r#"
        INSERT INTO invoices (
            id, facility_id, patient_id, invoice_number, status, gross_amount_minor,
            paid_amount_minor, encounter_id, visit_id, admission_case_id, issued_by_user_id
        )
        VALUES ($1, $2, $3, 'INV-DISCHARGE-BLOCKER', 'issued', 12500, 0, $4, $5, $6, $7)
        "#,
    )
    .bind(invoice_id)
    .bind(db.facility_id())
    .bind(admission.patient_id)
    .bind(encounter.id)
    .bind(visit.id)
    .bind(admission.id)
    .bind(db.owner_user_id())
    .execute(db.pool())
    .await
    .expect("unpaid invoice inserts");

    let after_sources = hms_db::ward::get_discharge_case(db.pool(), db.facility_id(), discharge.id)
        .await
        .expect("discharge reload succeeds")
        .expect("discharge exists");
    assert_eq!(
        blocker(&after_sources, DischargeBlockerKind::DischargeSummary).status,
        DischargeBlockerStatus::Completed
    );
    assert_eq!(
        blocker(&after_sources, DischargeBlockerKind::BillingClearance).status,
        DischargeBlockerStatus::Pending
    );

    hms_db::ward::hold_discharge_blocker(
        db.pool(),
        db.facility_id(),
        discharge.id,
        DischargeBlockerKind::BillingClearance,
        "Awaiting NHIS cashier closeout".to_owned(),
        db.owner_user_id(),
    )
    .await
    .expect("billing blocker hold succeeds");
    let held = hms_db::ward::get_discharge_case(db.pool(), db.facility_id(), discharge.id)
        .await
        .expect("held discharge reload succeeds")
        .expect("held discharge exists");
    let held_billing = blocker(&held, DischargeBlockerKind::BillingClearance);
    assert_eq!(held_billing.status, DischargeBlockerStatus::Held);
    assert_eq!(
        held_billing.hold_reason.as_deref(),
        Some("Awaiting NHIS cashier closeout")
    );

    hms_db::ward::override_discharge_blocker(
        db.pool(),
        db.facility_id(),
        discharge.id,
        DischargeBlockerKind::BillingClearance,
        "Approved by matron after cashier outage".to_owned(),
        db.owner_user_id(),
        chrono::Utc::now(),
    )
    .await
    .expect("billing blocker override succeeds");
    let overridden = hms_db::ward::get_discharge_case(db.pool(), db.facility_id(), discharge.id)
        .await
        .expect("overridden discharge reload succeeds")
        .expect("overridden discharge exists");
    assert!(!finance_task_open(&db, discharge.id).await);
    let overridden_billing = blocker(&overridden, DischargeBlockerKind::BillingClearance);
    assert_eq!(
        overridden_billing.status,
        DischargeBlockerStatus::Overridden
    );
    assert_eq!(
        overridden_billing.override_reason.as_deref(),
        Some("Approved by matron after cashier outage")
    );

    sqlx::query(
        "UPDATE invoices SET status = 'paid', paid_amount_minor = gross_amount_minor WHERE id = $1",
    )
    .bind(invoice_id)
    .execute(db.pool())
    .await
    .expect("invoice is paid");
    let after_billing_source =
        hms_db::ward::get_discharge_case(db.pool(), db.facility_id(), discharge.id)
            .await
            .expect("paid-billing discharge reload succeeds")
            .expect("paid-billing discharge exists");
    assert_eq!(
        blocker(
            &after_billing_source,
            DischargeBlockerKind::BillingClearance
        )
        .status,
        DischargeBlockerStatus::Completed
    );
}

#[tokio::test]
async fn admission_only_discharge_blockers_ignore_legacy_patient_wide_sources() {
    let db = hms_db::test_support::TestDb::hospital()
        .await
        .expect("test database is available");
    let scenario = db
        .scenario("legacy-discharge-sources")
        .admission_case_with_available_bed()
        .await
        .expect("admission scenario builds");
    let facility_id = db.facility_id();
    let owner_id = db.owner_user_id();
    let admission = hms_db::ward::activate_admission_case(
        db.pool(),
        facility_id,
        scenario.admission.id,
        owner_id,
    )
    .await
    .expect("activation query succeeds")
    .expect("admission activates");
    let discharge = hms_db::ward::request_discharge(
        db.pool(),
        uuid::Uuid::new_v4(),
        facility_id,
        &AdmissionContext {
            id: admission.id,
            patient_id: admission.patient_id,
            ward_id: admission.ward_id,
            bed_id: admission.bed_id,
            encounter_id: None,
            visit_id: None,
        },
        None,
        None,
        owner_id,
    )
    .await
    .expect("discharge request succeeds");
    sqlx::query("UPDATE discharge_cases SET pharmacy_required = true WHERE id = $1")
        .bind(discharge.id)
        .execute(db.pool())
        .await
        .expect("pharmacy requirement updates");

    sqlx::query(
        r#"
        INSERT INTO clinical_notes (
            id, facility_id, patient_id, note_type, title, body, status, created_by_user_id
        )
        VALUES (
            $1, $2, $3, 'doctor_note', 'Discharge summary',
            'Legacy note without admission provenance.', 'signed', $4
        )
        "#,
    )
    .bind(uuid::Uuid::new_v4())
    .bind(facility_id)
    .bind(admission.patient_id)
    .bind(owner_id)
    .execute(db.pool())
    .await
    .expect("legacy patient-wide summary inserts");
    sqlx::query(
        r#"
        INSERT INTO invoices (
            id, facility_id, patient_id, invoice_number, status, gross_amount_minor,
            paid_amount_minor, issued_by_user_id
        )
        VALUES ($1, $2, $3, 'INV-LEGACY-DISCHARGE', 'issued', 9000, 0, $4)
        "#,
    )
    .bind(uuid::Uuid::new_v4())
    .bind(facility_id)
    .bind(admission.patient_id)
    .bind(owner_id)
    .execute(db.pool())
    .await
    .expect("legacy patient-wide invoice inserts");
    let item_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM inventory_items WHERE facility_id = $1 AND controlled = false LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(db.pool())
    .await
    .expect("legacy pharmacy item exists");
    let location_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM storage_locations WHERE facility_id = $1 LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(db.pool())
    .await
    .expect("legacy pharmacy location exists");
    sqlx::query(
        r#"
        INSERT INTO pharmacy_dispenses (
            id, facility_id, patient_id, item_id, location_id, quantity, status,
            dispensed_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, 1, 'dispensed', $6)
        "#,
    )
    .bind(uuid::Uuid::new_v4())
    .bind(facility_id)
    .bind(admission.patient_id)
    .bind(item_id)
    .bind(location_id)
    .bind(owner_id)
    .execute(db.pool())
    .await
    .expect("legacy patient-wide dispense inserts");

    let reloaded = hms_db::ward::get_discharge_case(db.pool(), facility_id, discharge.id)
        .await
        .expect("contextless discharge reload succeeds")
        .expect("contextless discharge exists");
    assert_eq!(
        blocker(&reloaded, DischargeBlockerKind::DischargeSummary).status,
        DischargeBlockerStatus::Pending
    );
    assert_eq!(
        blocker(&reloaded, DischargeBlockerKind::BillingClearance).status,
        DischargeBlockerStatus::Completed
    );
    assert_eq!(
        blocker(&reloaded, DischargeBlockerKind::PharmacyClearance).status,
        DischargeBlockerStatus::Pending
    );
    assert_eq!(reloaded.invoice_summary.invoice_count, 0);

    let board_rows = hms_db::ward::list_ward_board(
        db.pool(),
        facility_id,
        Some(admission.ward_id),
        Some(admission.patient_id),
        None,
        None,
        WardBoardSort::Attention,
        None,
        10,
    )
    .await
    .expect("ward board reload succeeds");
    assert_eq!(board_rows.len(), 1);
    assert_eq!(board_rows[0].admission_id, admission.id);
    assert_eq!(board_rows[0].open_discharge_blocker_count, 3);
}

#[tokio::test]
async fn discharge_blockers_use_current_admission_context() {
    let db = hms_db::test_support::TestDb::hospital()
        .await
        .expect("test database is available");
    let scenario = db
        .scenario("discharge-context")
        .admission_case_with_available_bed()
        .await
        .expect("admission scenario builds");
    let facility_id = db.facility_id();
    let owner_id = db.owner_user_id();
    let patient_id = scenario.patient.id;

    let prior_visit = hms_db::care::check_in_visit(
        db.pool(),
        NewVisit {
            id: uuid::Uuid::new_v4(),
            facility_id,
            patient_id,
            appointment_id: None,
            clinic_id: None,
            created_by_user_id: owner_id,
        },
    )
    .await
    .expect("prior visit creates");
    let prior_encounter = hms_db::care::create_encounter(
        db.pool(),
        NewEncounter {
            id: uuid::Uuid::new_v4(),
            facility_id,
            patient_id,
            visit_id: Some(prior_visit.id),
            encounter_type: EncounterType::Outpatient,
            created_by_user_id: owner_id,
        },
    )
    .await
    .expect("prior encounter creates");
    sqlx::query("UPDATE admission_cases SET encounter_id = $1, visit_id = $2 WHERE id = $3")
        .bind(prior_encounter.id)
        .bind(prior_visit.id)
        .bind(scenario.admission.id)
        .execute(db.pool())
        .await
        .expect("prior admission context updates");
    let prior_admission = hms_db::ward::activate_admission_case(
        db.pool(),
        facility_id,
        scenario.admission.id,
        owner_id,
    )
    .await
    .expect("prior admission activation query succeeds")
    .expect("prior admission activates");
    let prior_discharge = hms_db::ward::request_discharge(
        db.pool(),
        uuid::Uuid::new_v4(),
        facility_id,
        &AdmissionContext {
            id: prior_admission.id,
            patient_id: prior_admission.patient_id,
            ward_id: prior_admission.ward_id,
            bed_id: prior_admission.bed_id,
            encounter_id: prior_admission.encounter_id,
            visit_id: prior_admission.visit_id,
        },
        None,
        None,
        owner_id,
    )
    .await
    .expect("prior discharge request succeeds");

    sqlx::query(
        r#"
        INSERT INTO clinical_notes (
            id, facility_id, patient_id, encounter_id, note_type, title, body, status,
            created_by_user_id
        )
        VALUES (
            $1, $2, $3, $4, 'doctor_note', 'Discharge summary',
            'Prior admission discharge summary.', 'signed', $5
        )
        "#,
    )
    .bind(uuid::Uuid::new_v4())
    .bind(facility_id)
    .bind(patient_id)
    .bind(prior_encounter.id)
    .bind(owner_id)
    .execute(db.pool())
    .await
    .expect("prior summary inserts");
    retain_pre_governance_summary_fixture(db.pool(), prior_discharge.id).await;
    sqlx::query(
        r#"
        INSERT INTO invoices (
            id, facility_id, patient_id, invoice_number, status, gross_amount_minor,
            paid_amount_minor, encounter_id, visit_id, admission_case_id, issued_by_user_id
        )
        VALUES ($1, $2, $3, 'INV-PRIOR-DISCHARGE', 'issued', 5000, 0, $4, $5, $6, $7)
        "#,
    )
    .bind(uuid::Uuid::new_v4())
    .bind(facility_id)
    .bind(patient_id)
    .bind(prior_encounter.id)
    .bind(prior_visit.id)
    .bind(prior_admission.id)
    .bind(owner_id)
    .execute(db.pool())
    .await
    .expect("prior unpaid invoice inserts");
    insert_dispensed_pharmacy_fulfillment(
        db.pool(),
        facility_id,
        patient_id,
        prior_admission.id,
        prior_encounter.id,
        prior_visit.id,
        owner_id,
        "prior",
    )
    .await;

    let legacy_item_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM inventory_items WHERE facility_id = $1 AND controlled = false LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(db.pool())
    .await
    .expect("legacy pharmacy item exists");
    let legacy_location_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM storage_locations WHERE facility_id = $1 LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(db.pool())
    .await
    .expect("legacy pharmacy location exists");
    sqlx::query(
        r#"
        INSERT INTO pharmacy_dispenses (
            id, facility_id, patient_id, item_id, location_id, quantity, status,
            dispensed_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, 1, 'dispensed', $6)
        "#,
    )
    .bind(uuid::Uuid::new_v4())
    .bind(facility_id)
    .bind(patient_id)
    .bind(legacy_item_id)
    .bind(legacy_location_id)
    .bind(owner_id)
    .execute(db.pool())
    .await
    .expect("legacy dispense inserts");

    hms_db::test_support::ward_lifecycle::clear_discharge_blockers(&db, prior_discharge.id)
        .await
        .expect("prior blockers explicitly cleared");
    hms_db::ward::complete_discharge(db.pool(), facility_id, prior_discharge.id)
        .await
        .expect("prior canonical discharge commits")
        .expect("prior discharge exists");
    hms_db::ward::release_cleaned_beds(
        db.pool(),
        facility_id,
        chrono::Utc::now() + chrono::Duration::days(1),
        100,
    )
    .await
    .expect("synthetic completed cleaning releases prior bed");

    let current_visit = hms_db::care::check_in_visit(
        db.pool(),
        NewVisit {
            id: uuid::Uuid::new_v4(),
            facility_id,
            patient_id,
            appointment_id: None,
            clinic_id: None,
            created_by_user_id: owner_id,
        },
    )
    .await
    .expect("current visit creates");
    let current_encounter = hms_db::care::create_encounter(
        db.pool(),
        NewEncounter {
            id: uuid::Uuid::new_v4(),
            facility_id,
            patient_id,
            visit_id: Some(current_visit.id),
            encounter_type: EncounterType::Outpatient,
            created_by_user_id: owner_id,
        },
    )
    .await
    .expect("current encounter creates");
    let current_case = hms_db::ward::create_admission_case(
        db.pool(),
        NewAdmissionCase {
            id: uuid::Uuid::new_v4(),
            facility_id,
            patient_id,
            ward_id: scenario.ward.id,
            encounter_id: Some(current_encounter.id),
            visit_id: Some(current_visit.id),
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("current admission case creates");
    let current_admission =
        hms_db::ward::activate_admission_case(db.pool(), facility_id, current_case.id, owner_id)
            .await
            .expect("current admission activation query succeeds")
            .expect("current admission activates");
    let current_discharge = hms_db::ward::request_discharge(
        db.pool(),
        uuid::Uuid::new_v4(),
        facility_id,
        &AdmissionContext {
            id: current_admission.id,
            patient_id,
            ward_id: current_admission.ward_id,
            bed_id: current_admission.bed_id,
            encounter_id: current_admission.encounter_id,
            visit_id: current_admission.visit_id,
        },
        None,
        None,
        owner_id,
    )
    .await
    .expect("current discharge request succeeds");
    sqlx::query("UPDATE discharge_cases SET pharmacy_required = true WHERE id = $1")
        .bind(current_discharge.id)
        .execute(db.pool())
        .await
        .expect("current pharmacy requirement updates");

    let current_without_sources =
        hms_db::ward::get_discharge_case(db.pool(), facility_id, current_discharge.id)
            .await
            .expect("current discharge reload succeeds")
            .expect("current discharge exists");
    assert_eq!(
        blocker(
            &current_without_sources,
            DischargeBlockerKind::DischargeSummary
        )
        .status,
        DischargeBlockerStatus::Pending
    );
    assert_eq!(
        blocker(
            &current_without_sources,
            DischargeBlockerKind::BillingClearance
        )
        .status,
        DischargeBlockerStatus::Completed
    );
    assert_eq!(
        blocker(
            &current_without_sources,
            DischargeBlockerKind::PharmacyClearance
        )
        .status,
        DischargeBlockerStatus::Pending
    );
    assert_eq!(current_without_sources.invoice_summary.invoice_count, 0);

    let board_without_sources = hms_db::ward::list_ward_board(
        db.pool(),
        facility_id,
        Some(scenario.ward.id),
        Some(patient_id),
        None,
        None,
        WardBoardSort::Attention,
        None,
        10,
    )
    .await
    .expect("board reload without current sources succeeds");
    assert_eq!(board_without_sources.len(), 1);
    assert_eq!(board_without_sources[0].admission_id, current_admission.id);
    assert_eq!(board_without_sources[0].open_discharge_blocker_count, 3);

    sqlx::query(
        r#"
        INSERT INTO clinical_notes (
            id, facility_id, patient_id, encounter_id, note_type, title, body, status,
            created_by_user_id
        )
        VALUES (
            $1, $2, $3, $4, 'doctor_note', 'Discharge summary',
            'Current admission discharge summary.', 'signed', $5
        )
        "#,
    )
    .bind(uuid::Uuid::new_v4())
    .bind(facility_id)
    .bind(patient_id)
    .bind(current_encounter.id)
    .bind(owner_id)
    .execute(db.pool())
    .await
    .expect("current summary inserts");
    retain_pre_governance_summary_fixture(db.pool(), current_discharge.id).await;
    sqlx::query(
        r#"
        INSERT INTO invoices (
            id, facility_id, patient_id, invoice_number, status, gross_amount_minor,
            paid_amount_minor, encounter_id, visit_id, admission_case_id, issued_by_user_id
        )
        VALUES ($1, $2, $3, 'INV-CURRENT-DISCHARGE', 'issued', 7500, 0, $4, $5, $6, $7)
        "#,
    )
    .bind(uuid::Uuid::new_v4())
    .bind(facility_id)
    .bind(patient_id)
    .bind(current_encounter.id)
    .bind(current_visit.id)
    .bind(current_admission.id)
    .bind(owner_id)
    .execute(db.pool())
    .await
    .expect("current unpaid invoice inserts");
    let current_fulfillment = insert_dispensed_pharmacy_fulfillment(
        db.pool(),
        facility_id,
        patient_id,
        current_admission.id,
        current_encounter.id,
        current_visit.id,
        owner_id,
        "current",
    )
    .await;

    let current_with_sources =
        hms_db::ward::get_discharge_case(db.pool(), facility_id, current_discharge.id)
            .await
            .expect("current discharge with sources reload succeeds")
            .expect("current discharge exists");
    assert_eq!(
        blocker(
            &current_with_sources,
            DischargeBlockerKind::DischargeSummary
        )
        .status,
        DischargeBlockerStatus::Completed
    );
    assert_eq!(
        blocker(
            &current_with_sources,
            DischargeBlockerKind::BillingClearance
        )
        .status,
        DischargeBlockerStatus::Pending
    );
    assert_eq!(
        blocker(
            &current_with_sources,
            DischargeBlockerKind::PharmacyClearance
        )
        .status,
        DischargeBlockerStatus::Pending
    );
    assert_eq!(current_with_sources.invoice_summary.invoice_count, 1);

    let board_with_sources = hms_db::ward::list_ward_board(
        db.pool(),
        facility_id,
        Some(scenario.ward.id),
        Some(patient_id),
        None,
        None,
        WardBoardSort::Attention,
        None,
        10,
    )
    .await
    .expect("board reload with current sources succeeds");
    assert_eq!(board_with_sources.len(), 1);
    assert_eq!(board_with_sources[0].admission_id, current_admission.id);
    assert_eq!(board_with_sources[0].open_discharge_blocker_count, 2);

    sqlx::query("UPDATE pharmacy_fulfillments SET dispensed_at = NULL WHERE id = $1")
        .bind(current_fulfillment)
        .execute(db.pool())
        .await
        .expect("legacy fulfillment header without a dispense time persists");
    let discharge_without_dispense_time =
        hms_db::ward::get_discharge_case(db.pool(), facility_id, current_discharge.id)
            .await
            .expect("discharge reload succeeds")
            .expect("discharge exists");
    assert_eq!(
        blocker(
            &discharge_without_dispense_time,
            DischargeBlockerKind::PharmacyClearance
        )
        .status,
        DischargeBlockerStatus::Pending
    );
    let board_detail =
        hms_db::ward::get_ward_board_admission(db.pool(), facility_id, current_admission.id)
            .await
            .expect("ward board detail reload succeeds")
            .expect("ward board admission exists");
    let board_list = hms_db::ward::list_ward_board(
        db.pool(),
        facility_id,
        Some(scenario.ward.id),
        Some(patient_id),
        None,
        None,
        WardBoardSort::Attention,
        None,
        10,
    )
    .await
    .expect("ward board list reload succeeds");
    assert_eq!(board_detail.open_discharge_blocker_count, 2);
    assert_eq!(board_list[0].open_discharge_blocker_count, 2);
}

async fn wait_for_discharge_lock_waiter(pool: &sqlx::PgPool, holder_pid: i32) -> i32 {
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let waiting = sqlx::query_scalar(
                "SELECT pid FROM pg_stat_activity
                 WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))
                 LIMIT 1",
            )
            .bind(holder_pid)
            .fetch_optional(pool)
            .await
            .expect("lock wait observation succeeds");
            if let Some(pid) = waiting {
                return pid;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("workflow queues behind the expected writer")
}

async fn finance_task_open(db: &hms_db::test_support::TestDb, id: uuid::Uuid) -> bool {
    hms_db::billing::admission_balances::queue(db.pool(), db.facility_id(), None, 25)
        .await
        .expect("open finance tasks load")
        .iter()
        .any(|item| item.discharge_case_id == id)
}

struct DischargeBillingFixture {
    db: hms_db::test_support::TestDb,
    admission: AdmissionContext,
    reviewer: uuid::Uuid,
    service_price: uuid::Uuid,
}

impl DischargeBillingFixture {
    async fn new(with_encounter: bool) -> Self {
        let db = hms_db::test_support::TestDb::hospital()
            .await
            .expect("hospital fixture is available");
        let scenario = db
            .scenario("discharge-payment-reversal")
            .admission_case_with_available_bed()
            .await
            .expect("admission scenario builds");
        let facility = db.facility_id();
        let actor = db.owner_user_id();
        let patient = scenario.patient.id;
        let visit = hms_db::care::check_in_visit(
            db.pool(),
            NewVisit {
                id: uuid::Uuid::new_v4(),
                facility_id: facility,
                patient_id: patient,
                appointment_id: None,
                clinic_id: None,
                created_by_user_id: actor,
            },
        )
        .await
        .expect("visit creates");
        let encounter = if with_encounter {
            Some(
                hms_db::care::create_encounter(
                    db.pool(),
                    NewEncounter {
                        id: uuid::Uuid::new_v4(),
                        facility_id: facility,
                        patient_id: patient,
                        visit_id: Some(visit.id),
                        encounter_type: EncounterType::Outpatient,
                        created_by_user_id: actor,
                    },
                )
                .await
                .expect("encounter creates")
                .id,
            )
        } else {
            None
        };
        sqlx::query("UPDATE admission_cases SET encounter_id=$1,visit_id=$2 WHERE id=$3")
            .bind(encounter)
            .bind(visit.id)
            .bind(scenario.admission.id)
            .execute(db.pool())
            .await
            .expect("admission has its selected care context");
        let admitted = hms_db::ward::activate_admission_case(
            db.pool(),
            facility,
            scenario.admission.id,
            actor,
        )
        .await
        .expect("activation succeeds")
        .expect("admission activates");
        let reviewer = sqlx::query_scalar(
            "INSERT INTO users(id,facility_id,email,display_name,password_hash,is_active,password_change_required)
             SELECT gen_random_uuid(),facility_id,'discharge-refund-reviewer@hms.local',
                    'Synthetic refund reviewer',password_hash,TRUE,FALSE
             FROM users WHERE facility_id=$1 AND id=$2 RETURNING id",
        )
        .bind(facility)
        .bind(actor)
        .fetch_one(db.pool())
        .await
        .expect("distinct billing reviewer is created");
        sqlx::query(
            "INSERT INTO user_permissions(user_id,permission_code) VALUES($1,'billing.manage')",
        )
        .bind(reviewer)
        .execute(db.pool())
        .await
        .expect("reviewer has billing management");
        sqlx::query("INSERT INTO user_features(user_id,feature_key) VALUES($1,'billing')")
            .bind(reviewer)
            .execute(db.pool())
            .await
            .expect("reviewer has billing feature");
        let service_price = hms_db::billing::list_service_catalog(
            db.pool(),
            facility,
            None,
            100,
            hms_db::billing::ServiceCatalogFilters {
                is_active: Some(true),
                ..Default::default()
            },
        )
        .await
        .expect("current service prices load")
        .into_iter()
        .find(|service| service.active && service.active_price_amount_minor.unwrap_or(0) > 0)
        .and_then(|service| service.active_price_id)
        .expect("a positively priced service exists");
        let admission = AdmissionContext {
            id: admitted.id,
            patient_id: admitted.patient_id,
            ward_id: admitted.ward_id,
            bed_id: admitted.bed_id,
            encounter_id: admitted.encounter_id,
            visit_id: admitted.visit_id,
        };
        Self {
            db,
            admission,
            reviewer,
            service_price,
        }
    }

    async fn request_discharge(&self) -> uuid::Uuid {
        let facility = self.db.facility_id();
        let actor = self.db.owner_user_id();
        let discharge = hms_db::ward::request_discharge(
            self.db.pool(),
            uuid::Uuid::new_v4(),
            facility,
            &self.admission,
            None,
            None,
            actor,
        )
        .await
        .expect("discharge request succeeds");
        hms_db::ward::override_discharge_blocker(
            self.db.pool(),
            facility,
            discharge.id,
            DischargeBlockerKind::DischargeSummary,
            "Synthetic reviewed summary override".to_owned(),
            actor,
            chrono::Utc::now(),
        )
        .await
        .expect("unrelated summary blocker has an explicit override")
        .expect("requested discharge remains");
        hms_db::ward::record_nursing_release(
            self.db.pool(),
            facility,
            discharge.id,
            "Synthetic release education".to_owned(),
            "Synthetic release instructions".to_owned(),
            actor,
        )
        .await
        .expect("nursing release is recorded");
        discharge.id
    }

    fn invoice(
        &self,
        admission_id: Option<uuid::Uuid>,
        encounter_id: Option<uuid::Uuid>,
        visit_id: Option<uuid::Uuid>,
    ) -> hms_db::billing::NewInvoice {
        let id = uuid::Uuid::new_v4();
        hms_db::billing::NewInvoice {
            id,
            facility_id: self.db.facility_id(),
            patient_id: self.admission.patient_id,
            admission_case_id: admission_id,
            encounter_id,
            visit_id,
            service_price_id: self.service_price,
            quantity: 1,
            invoice_number: format!("INV-{id}"),
            source_type: None,
            source_id: None,
            is_auto_generated: false,
            actor_user_id: self.db.owner_user_id(),
        }
    }

    async fn paid_invoice(
        &self,
        admission_id: Option<uuid::Uuid>,
        encounter_id: Option<uuid::Uuid>,
        visit_id: Option<uuid::Uuid>,
    ) -> hms_db::billing::NewPaymentReversal {
        let facility = self.db.facility_id();
        let actor = self.db.owner_user_id();
        let input = self.invoice(admission_id, encounter_id, visit_id);
        let invoice_id = input.id;
        let invoice = hms_db::billing::create_invoice(self.db.pool(), input)
            .await
            .expect("invoice is issued");
        let payment_id = uuid::Uuid::new_v4();
        hms_db::billing::create_payment(
            self.db.pool(),
            hms_db::billing::NewPayment {
                id: payment_id,
                facility_id: facility,
                invoice_id,
                receipt_id: uuid::Uuid::new_v4(),
                receipt_number: format!("RCT-{payment_id}"),
                amount_minor: invoice.gross_amount_minor,
                method: hms_domain::billing::PaymentMethod::MobileMoney,
                cash_session_id: None,
                actor_user_id: actor,
            },
        )
        .await
        .expect("invoice is paid");
        hms_db::billing::NewPaymentReversal {
            id: uuid::Uuid::new_v4(),
            facility_id: facility,
            payment_id,
            reversal_kind: hms_domain::billing::ReversalKind::Refund,
            amount_minor: 1,
            reason: "Synthetic reviewed refund".to_owned(),
            approved_by_user_id: self.reviewer,
            recorded_by_user_id: actor,
            reauthorized_at: chrono::Utc::now(),
            request_id: None,
        }
    }
}

#[tokio::test]
async fn completed_discharge_keeps_finance_open_until_payment_or_a_current_exception() {
    let fixture = DischargeBillingFixture::new(true).await;
    let db = &fixture.db;
    let facility = db.facility_id();
    let invoice = hms_db::billing::create_invoice(
        db.pool(),
        fixture.invoice(Some(fixture.admission.id), None, None),
    )
    .await
    .unwrap();
    let id = fixture.request_discharge().await;
    assert!(finance_task_open(db, id).await);
    let completed = hms_db::ward::complete_discharge(db.pool(), facility, id)
        .await
        .unwrap()
        .unwrap();
    assert!(finance_task_open(db, id).await);

    let approve = |kind| {
        hms_db::ward::override_discharge_blocker(
            db.pool(),
            facility,
            id,
            kind,
            "Reviewed finance exception".to_owned(),
            db.owner_user_id(),
            chrono::Utc::now(),
        )
    };
    assert!(approve(DischargeBlockerKind::NursingRelease)
        .await
        .unwrap()
        .is_none());
    let approved = approve(DischargeBlockerKind::BillingClearance)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(approved.discharged_at, completed.discharged_at);
    assert_eq!(
        approved.invoice_summary.patient_balance_due_minor,
        Some(invoice.gross_amount_minor)
    );
    assert!(!finance_task_open(db, id).await);

    let claim = hms_db::billing::create_claim(
        db.pool(),
        hms_db::billing::NewClaim {
            id: uuid::Uuid::new_v4(),
            facility_id: facility,
            invoice_id: invoice.id,
            claim_number: "SYNTHETIC-DISCHARGE".to_owned(),
            actor_user_id: db.owner_user_id(),
        },
    )
    .await
    .unwrap();
    assert!(finance_task_open(db, id).await, "new draft needs review");
    let pay = || {
        hms_db::billing::create_payment(
            db.pool(),
            hms_db::billing::NewPayment {
                id: uuid::Uuid::new_v4(),
                facility_id: facility,
                invoice_id: invoice.id,
                receipt_id: uuid::Uuid::new_v4(),
                receipt_number: "SYNTHETIC-RECEIPT".to_owned(),
                amount_minor: 1,
                method: hms_domain::billing::PaymentMethod::MobileMoney,
                cash_session_id: None,
                actor_user_id: db.owner_user_id(),
            },
        )
    };
    assert!(
        pay().await.is_err(),
        "unconfirmed split cannot authorize collection"
    );
    sqlx::query("UPDATE nhis_claims SET status='ready', updated_at=clock_timestamp() WHERE id=$1")
        .bind(claim.id)
        .execute(db.pool())
        .await
        .unwrap();
    assert!(!finance_task_open(db, id).await, "only insurer owes");
    assert!(
        pay().await.is_err(),
        "an insurer balance cannot be collected from the patient"
    );
    sqlx::query("UPDATE nhis_claims SET patient_liability_minor=1, payer_receivable_minor=amount_minor-1, updated_at=clock_timestamp() WHERE id=$1")
        .bind(claim.id).execute(db.pool()).await.unwrap();
    assert!(finance_task_open(db, id).await);
    pay().await.expect("only the patient share is collected");
    assert!(!finance_task_open(db, id).await);
    let saved = hms_db::ward::get_discharge_case(db.pool(), facility, id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(saved.invoice_summary.patient_balance_due_minor, Some(0));
    assert_eq!(saved.discharged_at, completed.discharged_at);
}

#[tokio::test]
async fn payment_reversal_preceding_discharge_request_reopens_exact_balance() {
    // An explicit admission and the independent visit fallback are each exact
    // sources even when no discharge request existed when the refund began.
    for explicit_admission in [true, false] {
        let fixture = DischargeBillingFixture::new(false).await;
        let db = &fixture.db;
        let source = if explicit_admission {
            fixture
                .paid_invoice(Some(fixture.admission.id), None, None)
                .await
        } else {
            fixture
                .paid_invoice(None, None, fixture.admission.visit_id)
                .await
        };
        let mut payment_holder = db.pool().begin().await.expect("payment holder begins");
        let payment_pid: i32 =
            sqlx::query_scalar("SELECT pg_backend_pid() FROM payments WHERE id=$1 FOR UPDATE")
                .bind(source.payment_id)
                .fetch_one(&mut *payment_holder)
                .await
                .expect("payment is held ahead of reversal");
        let pool = db.pool().clone();
        let reversal =
            tokio::spawn(
                async move { hms_db::billing::record_payment_reversal(&pool, source).await },
            );
        let reversal_pid = wait_for_discharge_lock_waiter(db.pool(), payment_pid).await;

        let discharge_id = fixture.request_discharge().await;
        let facility = db.facility_id();
        let clinical_pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .after_connect(|connection, _| {
                Box::pin(async move {
                    sqlx::query("SET SESSION default_transaction_isolation = 'repeatable read'")
                        .execute(connection)
                        .await?;
                    Ok(())
                })
            })
            .connect_with(db.pool().connect_options().as_ref().clone())
            .await
            .expect("isolated clinical pool connects");
        let inherited: String = sqlx::query_scalar("SHOW default_transaction_isolation")
            .fetch_one(&clinical_pool)
            .await
            .expect("clinical session default is observable");
        assert_eq!(inherited, "repeatable read");
        let pool = clinical_pool.clone();
        let completion = tokio::spawn(async move {
            hms_db::ward::complete_discharge(&pool, facility, discharge_id).await
        });
        // Completion has read the clinical parents before it waits here.
        // Its balance must use a new snapshot once the refund commits.
        wait_for_discharge_lock_waiter(db.pool(), reversal_pid).await;
        payment_holder
            .commit()
            .await
            .expect("payment lock releases");

        assert_eq!(
            reversal
                .await
                .expect("refund task finishes")
                .expect("refund records")
                .amount_minor,
            1,
        );
        let completed = completion
            .await
            .expect("discharge task finishes")
            .expect("the preceding refund leaves a financial follow-up without blocking discharge")
            .expect("requested discharge exists");
        clinical_pool.close().await;
        assert_eq!(completed.status, DischargeStatus::Completed);
        let discharge = hms_db::ward::get_discharge_case(db.pool(), facility, discharge_id)
            .await
            .expect("discharge reloads")
            .expect("request remains");
        assert_eq!(discharge.status, DischargeStatus::Completed);
        assert_eq!(discharge.invoice_summary.patient_balance_due_minor, Some(1));
        assert!(!blocker(&discharge, DischargeBlockerKind::BillingClearance).blocking);
        assert_eq!(
            blocker(&discharge, DischargeBlockerKind::BillingClearance).status,
            DischargeBlockerStatus::Pending,
        );
    }
}

#[tokio::test]
async fn completion_precedes_encounter_refund_and_unrelated_visit_refund_remains_available() {
    let fixture = DischargeBillingFixture::new(true).await;
    let db = &fixture.db;
    let facility = db.facility_id();
    let current = fixture
        .paid_invoice(
            None,
            fixture.admission.encounter_id,
            fixture.admission.visit_id,
        )
        .await;
    let unmatched = fixture
        .paid_invoice(None, None, fixture.admission.visit_id)
        .await;
    let discharge_id = fixture.request_discharge().await;
    let mut bed_holder = db.pool().begin().await.expect("bed holder begins");
    let bed_pid: i32 =
        sqlx::query_scalar("SELECT pg_backend_pid() FROM beds WHERE id=$1 FOR UPDATE")
            .bind(fixture.admission.bed_id.expect("admission has a bed"))
            .fetch_one(&mut *bed_holder)
            .await
            .expect("bed update is held after blocker evaluation");
    assert!(!finance_task_open(db, discharge_id).await);
    let pool = db.pool().clone();
    let completion = tokio::spawn(async move {
        hms_db::ward::complete_discharge(&pool, facility, discharge_id).await
    });
    let completion_pid = wait_for_discharge_lock_waiter(db.pool(), bed_pid).await;

    // With an inherited encounter, a visit-only invoice belongs to no
    // clearance source for this discharge, even when its patient/visit match.
    let unrelated = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        hms_db::billing::record_payment_reversal(db.pool(), unmatched),
    )
    .await
    .expect("the unrelated refund is independent of discharge")
    .expect("unrelated refund records");
    assert_eq!(unrelated.amount_minor, 1);

    let pool = db.pool().clone();
    let payment_id = current.payment_id;
    let refund =
        tokio::spawn(async move { hms_db::billing::record_payment_reversal(&pool, current).await });
    wait_for_discharge_lock_waiter(db.pool(), completion_pid).await;
    assert!(
        hms_db::billing::payment_reversal_ledger(db.pool(), facility, payment_id)
            .await
            .expect("ledger reads during completion")
            .is_empty()
    );
    bed_holder.commit().await.expect("bed lock releases");

    let completed = completion
        .await
        .expect("completion task finishes")
        .expect("discharge succeeds")
        .expect("discharge completes");
    assert_eq!(completed.status, DischargeStatus::Completed);
    assert_eq!(completed.invoice_summary.patient_balance_due_minor, Some(0));
    assert_eq!(completed.invoice_summary.invoice_count, 1);

    assert_eq!(
        refund
            .await
            .expect("refund task finishes")
            .expect("late refund records")
            .amount_minor,
        1,
    );
    let persisted = hms_db::ward::get_discharge_case(db.pool(), facility, discharge_id)
        .await
        .expect("discharge reloads")
        .expect("discharge record remains");
    assert_eq!(persisted.status, DischargeStatus::Completed);
    assert_eq!(persisted.discharged_at, completed.discharged_at);
    assert_eq!(persisted.invoice_summary.patient_balance_due_minor, Some(1));
    assert!(finance_task_open(db, discharge_id).await);
}

#[tokio::test]
async fn independent_invoice_started_before_request_remains_due_after_clinical_discharge() {
    // Exercise the encounter and visit-only branches of the live blocker query.
    for with_encounter in [true, false] {
        let fixture = DischargeBillingFixture::new(with_encounter).await;
        let db = &fixture.db;
        let facility = db.facility_id();
        let mut price_holder = db.pool().begin().await.expect("price holder begins");
        let price_pid: i32 = sqlx::query_scalar(
            "SELECT pg_backend_pid()
             FROM service_prices p JOIN service_catalog c ON c.id=p.service_id
             WHERE p.id=$1 FOR UPDATE OF c",
        )
        .bind(fixture.service_price)
        .fetch_one(&mut *price_holder)
        .await
        .expect("service row is held before invoice issue");
        let input = fixture.invoice(
            None,
            fixture.admission.encounter_id,
            fixture.admission.visit_id,
        );
        let invoice_id = input.id;
        let pool = db.pool().clone();
        let issuing =
            tokio::spawn(async move { hms_db::billing::create_invoice(&pool, input).await });
        // The invoice is already waiting for the service and has passed the
        // existing requested-discharge row lookup before any request exists.
        let issue_pid = wait_for_discharge_lock_waiter(db.pool(), price_pid).await;
        let discharge_id = fixture.request_discharge().await;
        let pool = db.pool().clone();
        let mut completion = tokio::spawn(async move {
            hms_db::ward::complete_discharge(&pool, facility, discharge_id).await
        });
        tokio::select! {
            _ = wait_for_discharge_lock_waiter(db.pool(), issue_pid) => {}
            _ = &mut completion => panic!("completion returned before the same-episode invoice published"),
        }
        price_holder.commit().await.expect("service lock releases");

        let invoice = issuing
            .await
            .expect("invoice task finishes")
            .expect("invoice publishes");
        assert_eq!(invoice.id, invoice_id);
        assert!(invoice.gross_amount_minor > 0);
        let completed = completion
            .await
            .expect("completion task finishes")
            .expect("clinical discharge proceeds with an outstanding financial balance")
            .expect("requested discharge exists");
        assert_eq!(completed.status, DischargeStatus::Completed);

        let discharge = hms_db::ward::get_discharge_case(db.pool(), facility, discharge_id)
            .await
            .expect("requested discharge reloads")
            .expect("request remains");
        assert_eq!(discharge.status, DischargeStatus::Completed);
        assert_eq!(discharge.invoice_summary.invoice_count, 1);
        assert_eq!(
            discharge.invoice_summary.patient_balance_due_minor,
            Some(invoice.gross_amount_minor)
        );
        assert!(!blocker(&discharge, DischargeBlockerKind::BillingClearance).blocking);
        assert_eq!(
            blocker(&discharge, DischargeBlockerKind::BillingClearance).status,
            DischargeBlockerStatus::Pending,
        );
        assert!(finance_task_open(db, discharge_id).await);
        let target = hms_db::billing::admission_balances::target(db.pool(), facility, discharge_id)
            .await
            .unwrap()
            .unwrap();
        let balances = hms_db::billing::admission_balances::balances(
            db.pool(),
            facility,
            discharge_id,
            target,
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(balances.currencies.len(), 1);
        assert_eq!(
            balances.currencies[0].patient_due_minor,
            invoice.gross_amount_minor.to_string()
        );
    }
}

#[tokio::test]
async fn discharge_completion_moves_bed_to_cleaning_then_releases_after_policy_interval() {
    let db = hms_db::test_support::TestDb::hospital()
        .await
        .expect("test database is available");
    let scenario = db
        .scenario("discharge-cleaning")
        .admission_case_with_available_bed()
        .await
        .expect("admission scenario builds");
    let visit = hms_db::care::check_in_visit(
        db.pool(),
        NewVisit {
            id: uuid::Uuid::new_v4(),
            facility_id: db.facility_id(),
            patient_id: scenario.patient.id,
            appointment_id: None,
            clinic_id: None,
            created_by_user_id: db.owner_user_id(),
        },
    )
    .await
    .expect("visit creates");
    let encounter = hms_db::care::create_encounter(
        db.pool(),
        NewEncounter {
            id: uuid::Uuid::new_v4(),
            facility_id: db.facility_id(),
            patient_id: scenario.patient.id,
            visit_id: Some(visit.id),
            encounter_type: EncounterType::Outpatient,
            created_by_user_id: db.owner_user_id(),
        },
    )
    .await
    .expect("encounter creates");
    sqlx::query("UPDATE admission_cases SET encounter_id = $1, visit_id = $2 WHERE id = $3")
        .bind(encounter.id)
        .bind(visit.id)
        .bind(scenario.admission.id)
        .execute(db.pool())
        .await
        .expect("admission context updates");
    sqlx::query("UPDATE wards SET bed_cleaning_minutes_override = 5 WHERE id = $1")
        .bind(scenario.ward.id)
        .execute(db.pool())
        .await
        .expect("ward cleaning override updates");
    let admission = hms_db::ward::activate_admission_case(
        db.pool(),
        db.facility_id(),
        scenario.admission.id,
        db.owner_user_id(),
    )
    .await
    .expect("activation query succeeds")
    .expect("admission activates");

    let discharge = hms_db::ward::request_discharge(
        db.pool(),
        uuid::Uuid::new_v4(),
        db.facility_id(),
        &AdmissionContext {
            id: admission.id,
            patient_id: admission.patient_id,
            ward_id: admission.ward_id,
            bed_id: admission.bed_id,
            encounter_id: admission.encounter_id,
            visit_id: admission.visit_id,
        },
        None,
        None,
        db.owner_user_id(),
    )
    .await
    .expect("discharge request succeeds");
    sqlx::query(
        r#"
        INSERT INTO clinical_notes (
            id, facility_id, patient_id, encounter_id, note_type, title, body, status,
            created_by_user_id
        )
        VALUES ($1, $2, $3, $4, 'doctor_note', 'Discharge summary', 'Stable.', 'signed', $5)
        "#,
    )
    .bind(uuid::Uuid::new_v4())
    .bind(db.facility_id())
    .bind(admission.patient_id)
    .bind(encounter.id)
    .bind(db.owner_user_id())
    .execute(db.pool())
    .await
    .expect("signed discharge summary inserts");
    retain_pre_governance_summary_fixture(db.pool(), discharge.id).await;
    hms_db::ward::record_nursing_release(
        db.pool(),
        db.facility_id(),
        discharge.id,
        "Medication safety and red flags reviewed.".to_owned(),
        "Return immediately if fever or bleeding develops.".to_owned(),
        db.owner_user_id(),
    )
    .await
    .expect("nursing release records");

    sqlx::query("UPDATE admission_cases SET status = 'admitted' WHERE id = $1")
        .bind(admission.id)
        .execute(db.pool())
        .await
        .expect("legacy admission mismatch is staged");
    let error = hms_db::ward::complete_discharge(db.pool(), db.facility_id(), discharge.id)
        .await
        .expect_err("completion requires a pending admission");
    assert!(error.is::<hms_db::ward::DischargeAdmissionNotPending>());
    let context = hms_db::ward::get_admission_context(db.pool(), db.facility_id(), admission.id)
        .await
        .expect("admission reload succeeds")
        .expect("admitted case remains");
    hms_db::ward::request_discharge(
        db.pool(),
        uuid::Uuid::new_v4(),
        db.facility_id(),
        &context,
        None,
        None,
        db.owner_user_id(),
    )
    .await
    .expect("canonical request restores pending discharge");

    let priced_service = hms_db::billing::list_service_catalog(
        db.pool(),
        db.facility_id(),
        None,
        100,
        hms_db::billing::ServiceCatalogFilters {
            is_active: Some(true),
            ..Default::default()
        },
    )
    .await
    .expect("active services load")
    .into_iter()
    .find(|service| service.active && service.active_price_amount_minor.unwrap_or_default() > 0)
    .expect("a positively priced service exists");
    let price_id = priced_service.active_price_id.expect("active price exists");
    let facility = db.facility_id();
    let discharge_id = discharge.id;
    let patient_id = admission.patient_id;
    let actor = db.owner_user_id();
    let encounter_id = encounter.id;
    let visit_id = visit.id;
    let invoice_input = |id| hms_db::billing::NewInvoice {
        id,
        facility_id: facility,
        patient_id,
        admission_case_id: None,
        encounter_id: Some(encounter_id),
        visit_id: Some(visit_id),
        service_price_id: price_id,
        quantity: 1,
        invoice_number: format!("INV-{id}"),
        source_type: None,
        source_id: None,
        is_auto_generated: false,
        actor_user_id: actor,
    };

    let mut admission_holder = db
        .pool()
        .begin()
        .await
        .expect("admission transaction starts");
    let admission_pid: i32 =
        sqlx::query_scalar("SELECT pg_backend_pid() FROM admission_cases WHERE id=$1 FOR UPDATE")
            .bind(admission.id)
            .fetch_one(&mut *admission_holder)
            .await
            .expect("test holds the admission row before completion");
    let pool = db.pool().clone();
    let completion = tokio::spawn(async move {
        hms_db::ward::complete_discharge(&pool, facility, discharge_id).await
    });
    let completion_pid = wait_for_discharge_lock_waiter(db.pool(), admission_pid).await;

    let pool = db.pool().clone();
    let late_input = invoice_input(uuid::Uuid::new_v4());
    let late_issue =
        tokio::spawn(async move { hms_db::billing::create_invoice(&pool, late_input).await });
    wait_for_discharge_lock_waiter(db.pool(), completion_pid).await;
    admission_holder
        .commit()
        .await
        .expect("releases the admission row");

    let completed = completion
        .await
        .expect("completion task finishes")
        .expect("discharge complete query succeeds")
        .expect("discharge completes");
    assert_eq!(completed.status, DischargeStatus::Completed);
    let later_invoice = late_issue
        .await
        .expect("late invoice task finishes")
        .expect("a later billing invoice remains valid");
    assert!(later_invoice.issued_at > completed.discharged_at.expect("discharge time is recorded"));

    let context = hms_db::ward::get_admission_context(db.pool(), db.facility_id(), admission.id)
        .await
        .expect("admission context loads")
        .expect("discharged admission exists");
    assert!(hms_db::ward::request_discharge(
        db.pool(),
        uuid::Uuid::new_v4(),
        db.facility_id(),
        &context,
        None,
        None,
        db.owner_user_id(),
    )
    .await
    .is_err());
    let persisted = hms_db::ward::get_discharge_case(db.pool(), db.facility_id(), discharge.id)
        .await
        .expect("completed discharge reloads")
        .expect("completed discharge exists");
    assert_eq!(persisted.status, DischargeStatus::Completed);
    assert_eq!(persisted.discharged_at, completed.discharged_at);
    let discharged_admission =
        hms_db::ward::get_admission_case(db.pool(), db.facility_id(), admission.id)
            .await
            .expect("discharged admission reloads")
            .expect("discharged admission exists");
    assert_eq!(discharged_admission.status, AdmissionStatus::Discharged);

    let cleaning_bed = hms_db::ward::get_bed_by_id(
        db.pool(),
        db.facility_id(),
        admission.bed_id.expect("admission has bed"),
    )
    .await
    .expect("bed reload succeeds")
    .expect("bed exists");
    assert_eq!(cleaning_bed.status, BedStatus::Cleaning);

    let early_release = hms_db::ward::release_cleaned_beds(
        db.pool(),
        db.facility_id(),
        chrono::Utc::now() + chrono::Duration::minutes(4),
        25,
    )
    .await
    .expect("early cleaning release succeeds");
    assert_eq!(early_release, 0);

    let released = hms_db::ward::release_cleaned_beds(
        db.pool(),
        db.facility_id(),
        chrono::Utc::now() + chrono::Duration::minutes(6),
        25,
    )
    .await
    .expect("due cleaning release succeeds");
    assert_eq!(released, 1);
    let available_bed = hms_db::ward::get_bed_by_id(
        db.pool(),
        db.facility_id(),
        admission.bed_id.expect("admission has bed"),
    )
    .await
    .expect("bed reload succeeds")
    .expect("bed exists");
    assert_eq!(available_bed.status, BedStatus::Available);
}

#[tokio::test]
async fn ward_board_can_be_filtered_by_ward_and_patient() {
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
    let first_ward_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM wards WHERE facility_id = $1 ORDER BY created_at, id LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("ward exists");
    let second_ward_id = uuid::Uuid::new_v4();
    let second_bed_id = uuid::Uuid::new_v4();
    sqlx::query(
        r#"
        INSERT INTO wards (id, facility_id, code, name, status)
        VALUES ($1, $2, 'isolation', 'Isolation Ward', $3)
        "#,
    )
    .bind(second_ward_id)
    .bind(facility_id)
    .bind(hms_db::codec::encode(WardStatus::Active).expect("ward status encodes"))
    .execute(&pool)
    .await
    .expect("second ward inserts");
    sqlx::query(
        r#"
        INSERT INTO beds (id, facility_id, ward_id, bed_code, status)
        VALUES ($1, $2, $3, 'I-01', $4)
        "#,
    )
    .bind(second_bed_id)
    .bind(facility_id)
    .bind(second_ward_id)
    .bind(hms_db::codec::encode(BedStatus::Available).expect("bed status encodes"))
    .execute(&pool)
    .await
    .expect("second ward bed inserts");
    let ward_ids = [first_ward_id, second_ward_id];
    let patient_ids = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM patients WHERE facility_id = $1 ORDER BY created_at, id LIMIT 2",
    )
    .bind(facility_id)
    .fetch_all(&pool)
    .await
    .expect("patients exist");
    assert!(patient_ids.len() >= 2);

    for (patient_id, ward_id) in patient_ids.iter().zip(ward_ids.iter()) {
        let admission_case = hms_db::ward::create_admission_case(
            &pool,
            NewAdmissionCase {
                id: uuid::Uuid::new_v4(),
                facility_id,
                patient_id: *patient_id,
                ward_id: *ward_id,
                encounter_id: None,
                visit_id: None,
                actor_user_id: owner_id,
            },
        )
        .await
        .expect("admission case is created");
        hms_db::ward::activate_admission_case(&pool, facility_id, admission_case.id, owner_id)
            .await
            .expect("activation query succeeds")
            .expect("case is activated");
    }

    let all_board = hms_db::ward::list_ward_board(
        &pool,
        facility_id,
        None,
        None,
        None,
        None,
        WardBoardSort::Admitted,
        None,
        25,
    )
    .await
    .expect("ward board list succeeds");
    assert!(all_board.iter().any(|item| item.ward_id == ward_ids[0]));
    assert!(all_board.iter().any(|item| item.ward_id == ward_ids[1]));

    let scoped_board = hms_db::ward::list_ward_board(
        &pool,
        facility_id,
        Some(ward_ids[0]),
        None,
        None,
        None,
        WardBoardSort::Admitted,
        None,
        25,
    )
    .await
    .expect("ward-scoped board list succeeds");
    assert!(!scoped_board.is_empty());
    assert!(scoped_board.iter().all(|item| item.ward_id == ward_ids[0]));
    assert!(!scoped_board.iter().any(|item| item.ward_id == ward_ids[1]));

    let patient_scoped_board = hms_db::ward::list_ward_board(
        &pool,
        facility_id,
        None,
        Some(patient_ids[0]),
        None,
        None,
        WardBoardSort::Admitted,
        None,
        25,
    )
    .await
    .expect("patient-scoped board list succeeds");
    assert!(!patient_scoped_board.is_empty());
    assert!(patient_scoped_board
        .iter()
        .all(|item| item.patient_id == patient_ids[0]));
    assert!(!patient_scoped_board
        .iter()
        .any(|item| item.patient_id == patient_ids[1]));
}

#[tokio::test]
async fn admission_case_invalid_transitions_fail_without_partial_writes() {
    let db = hms_db::test_support::TestDb::hospital()
        .await
        .expect("test database is available");
    let scenario = db
        .scenario("admission-invalid")
        .admission_case_with_available_bed()
        .await
        .expect("admission scenario builds");

    let reserved = hms_db::ward::reserve_admission_bed(
        db.pool(),
        db.facility_id(),
        scenario.admission.id,
        Some(scenario.bed.id),
        db.owner_user_id(),
    )
    .await
    .expect("bed reserve query succeeds")
    .expect("bed reserve returns admission");
    assert_eq!(reserved.status, AdmissionStatus::ReadyForActivation);
    assert_eq!(reserved.bed_id, Some(scenario.bed.id));

    let second_patient = db
        .scenario("admission-second")
        .registered_patient()
        .await
        .expect("second patient creates");
    let second_case = hms_db::ward::create_admission_case(
        db.pool(),
        NewAdmissionCase {
            id: uuid::Uuid::new_v4(),
            facility_id: db.facility_id(),
            patient_id: second_patient.id,
            ward_id: scenario.ward.id,
            encounter_id: None,
            visit_id: None,
            actor_user_id: db.owner_user_id(),
        },
    )
    .await
    .expect("second admission case creates");
    assert!(
        hms_db::ward::reserve_admission_bed(
            db.pool(),
            db.facility_id(),
            second_case.id,
            Some(scenario.bed.id),
            db.owner_user_id(),
        )
        .await
        .expect("second reserve query succeeds")
        .is_none(),
        "reserved bed must not be assigned to a second admission case"
    );
    let second_after_failed_reserve =
        hms_db::ward::get_admission_case(db.pool(), db.facility_id(), second_case.id)
            .await
            .expect("second admission reload succeeds")
            .expect("second admission exists");
    assert_eq!(
        second_after_failed_reserve.status,
        AdmissionStatus::ReadyForActivation
    );
    assert_eq!(second_after_failed_reserve.bed_id, None);

    let cancelled = hms_db::ward::cancel_admission_case(
        db.pool(),
        db.facility_id(),
        scenario.admission.id,
        db.owner_user_id(),
    )
    .await
    .expect("cancel query succeeds")
    .expect("cancel returns admission");
    assert_eq!(cancelled.status, AdmissionStatus::Cancelled);
    let released_bed = hms_db::ward::get_bed_by_id(db.pool(), db.facility_id(), scenario.bed.id)
        .await
        .expect("bed reload succeeds")
        .expect("bed exists");
    assert_eq!(released_bed.status, BedStatus::Available);

    assert!(
        hms_db::ward::activate_admission_case(
            db.pool(),
            db.facility_id(),
            scenario.admission.id,
            db.owner_user_id(),
        )
        .await
        .expect("cancelled activation query succeeds")
        .is_none(),
        "cancelled admission must not be activated"
    );
    assert!(
        hms_db::ward::cancel_admission_case(
            db.pool(),
            db.facility_id(),
            scenario.admission.id,
            db.owner_user_id(),
        )
        .await
        .expect("double cancel query succeeds")
        .is_none(),
        "cancelled admission must not be cancelled twice"
    );

    let cancelled_after_failed_transitions =
        hms_db::ward::get_admission_case(db.pool(), db.facility_id(), scenario.admission.id)
            .await
            .expect("cancelled admission reload succeeds")
            .expect("cancelled admission exists");
    assert_eq!(
        cancelled_after_failed_transitions.status,
        AdmissionStatus::Cancelled
    );
    let bed_after_failed_transitions =
        hms_db::ward::get_bed_by_id(db.pool(), db.facility_id(), scenario.bed.id)
            .await
            .expect("bed reload succeeds")
            .expect("bed exists");
    assert_eq!(bed_after_failed_transitions.status, BedStatus::Available);
}

#[tokio::test]
async fn concurrent_bed_reservations_allow_only_one_admission_case() {
    let db = hms_db::test_support::TestDb::hospital()
        .await
        .expect("test database is available");
    let first = db
        .scenario("reserve-first")
        .admission_case_with_available_bed()
        .await
        .expect("first admission scenario builds");
    let second_patient = db
        .scenario("reserve-second")
        .registered_patient()
        .await
        .expect("second patient creates");
    let second_case = hms_db::ward::create_admission_case(
        db.pool(),
        NewAdmissionCase {
            id: uuid::Uuid::new_v4(),
            facility_id: db.facility_id(),
            patient_id: second_patient.id,
            ward_id: first.ward.id,
            encounter_id: None,
            visit_id: None,
            actor_user_id: db.owner_user_id(),
        },
    )
    .await
    .expect("second admission case creates");

    let reserve_first = hms_db::ward::reserve_admission_bed(
        db.pool(),
        db.facility_id(),
        first.admission.id,
        Some(first.bed.id),
        db.owner_user_id(),
    );
    let reserve_second = hms_db::ward::reserve_admission_bed(
        db.pool(),
        db.facility_id(),
        second_case.id,
        Some(first.bed.id),
        db.owner_user_id(),
    );
    let (first_result, second_result) = tokio::join!(reserve_first, reserve_second);
    let first_result = first_result.expect("first reserve query succeeds");
    let second_result = second_result.expect("second reserve query succeeds");

    assert_eq!(
        (first_result.is_some() as usize) + (second_result.is_some() as usize),
        1,
        "only one concurrent reservation may claim the bed"
    );

    let first_after =
        hms_db::ward::get_admission_case(db.pool(), db.facility_id(), first.admission.id)
            .await
            .expect("first admission reload succeeds")
            .expect("first admission exists");
    let second_after =
        hms_db::ward::get_admission_case(db.pool(), db.facility_id(), second_case.id)
            .await
            .expect("second admission reload succeeds")
            .expect("second admission exists");
    assert_eq!(
        (first_after.bed_id == Some(first.bed.id)) as usize
            + (second_after.bed_id == Some(first.bed.id)) as usize,
        1,
        "only one admission case may retain the requested bed"
    );
    let bed_after = hms_db::ward::get_bed_by_id(db.pool(), db.facility_id(), first.bed.id)
        .await
        .expect("bed reload succeeds")
        .expect("bed exists");
    assert_eq!(bed_after.status, BedStatus::Reserved);
}

#[tokio::test]
async fn nursing_observations_alerts_fluids_and_stock_requests_are_facility_scoped() {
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
    let ward_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM wards WHERE facility_id = $1 ORDER BY created_at, id LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("ward exists");
    let patient_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM patients WHERE facility_id = $1 ORDER BY created_at, id LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("patient exists");

    let admission_case = hms_db::ward::create_admission_case(
        &pool,
        NewAdmissionCase {
            id: uuid::Uuid::new_v4(),
            facility_id,
            patient_id,
            ward_id,
            encounter_id: None,
            visit_id: None,
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("admission case is created");
    let admission =
        hms_db::ward::activate_admission_case(&pool, facility_id, admission_case.id, owner_id)
            .await
            .expect("activation query succeeds")
            .expect("admission is active");

    let recent_recorded_at = chrono::DateTime::parse_from_rfc3339("2026-05-10T09:00:00Z")
        .expect("recent timestamp parses")
        .with_timezone(&chrono::Utc);
    let stale_recorded_at = chrono::DateTime::parse_from_rfc3339("2026-05-07T09:00:00Z")
        .expect("stale timestamp parses")
        .with_timezone(&chrono::Utc);
    let vitals = hms_db::ward::create_patient_vitals(
        &pool,
        NewPatientVitals {
            id: uuid::Uuid::new_v4(),
            facility_id,
            admission_case_id: admission.id,
            patient_id,
            recorded_at: recent_recorded_at,
            temperature_c: Some(37.5),
            systolic_bp: Some(120),
            diastolic_bp: Some(80),
            pulse: Some(88),
            respiratory_rate: Some(18),
            oxygen_saturation: Some(98),
            recorded_by_user_id: owner_id,
        },
    )
    .await
    .expect("vitals create succeeds");
    assert_eq!(vitals.patient_id, patient_id);

    hms_db::ward::create_patient_vitals(
        &pool,
        NewPatientVitals {
            id: uuid::Uuid::new_v4(),
            facility_id,
            admission_case_id: admission.id,
            patient_id,
            recorded_at: stale_recorded_at,
            temperature_c: Some(36.8),
            systolic_bp: Some(118),
            diastolic_bp: Some(76),
            pulse: Some(72),
            respiratory_rate: Some(16),
            oxygen_saturation: Some(99),
            recorded_by_user_id: owner_id,
        },
    )
    .await
    .expect("stale vitals create succeeds");

    let recent_patient_vitals = hms_db::ward::list_patient_vitals(
        &pool,
        facility_id,
        Some(patient_id),
        Some(admission.id),
        Some(recent_recorded_at - chrono::Duration::hours(48)),
        None,
        25,
    )
    .await
    .expect("patient-filtered vitals list succeeds");
    assert_eq!(recent_patient_vitals.len(), 1);
    assert_eq!(recent_patient_vitals[0].id, vitals.id);
    assert_eq!(recent_patient_vitals[0].patient_id, patient_id);

    let alert = hms_db::ward::create_nursing_alert(
        &pool,
        NewNursingAlert {
            id: uuid::Uuid::new_v4(),
            facility_id,
            admission_case_id: admission.id,
            patient_id,
            severity: NursingAlertSeverity::High,
            title: "High fever watch".to_owned(),
            created_by_user_id: owner_id,
        },
    )
    .await
    .expect("alert create succeeds");
    assert_eq!(alert.status, NursingAlertStatus::Open);
    let acknowledged =
        hms_db::ward::acknowledge_nursing_alert(&pool, facility_id, alert.id, owner_id)
            .await
            .expect("acknowledge query succeeds")
            .expect("alert exists");
    assert_eq!(acknowledged.status, NursingAlertStatus::Acknowledged);

    let other_facility = uuid::Uuid::new_v4();
    let task = hms_db::ward::create_nursing_task(
        &pool,
        NewNursingTask {
            id: uuid::Uuid::new_v4(),
            facility_id,
            admission_case_id: admission.id,
            patient_id,
            ward_id,
            task_type: NursingTaskType::Observation,
            title: None,
            instruction: None,
            due_at: chrono::Utc::now(),
            assigned_to_user_id: Some(owner_id),
            actor_user_id: owner_id,
        },
    )
    .await
    .expect("nursing task create succeeds");
    assert_eq!(task.status, NursingTaskStatus::Open);
    let cancelled_task = hms_db::ward::cancel_nursing_task(&pool, facility_id, task.id)
        .await
        .expect("nursing task cancel query succeeds")
        .expect("nursing task exists");
    assert_eq!(cancelled_task.status, NursingTaskStatus::Cancelled);
    assert!(
        hms_db::ward::cancel_nursing_task(&pool, other_facility, task.id)
            .await
            .expect("cross-facility nursing task cancel query succeeds")
            .is_none()
    );

    let event = hms_db::ward::create_monitoring_event(
        &pool,
        NewMonitoringEvent {
            id: uuid::Uuid::new_v4(),
            facility_id,
            admission_case_id: admission.id,
            patient_id,
            event_kind: MonitoringEventKind::Observation,
            summary: "Hourly observation completed".to_owned(),
            recorded_at: chrono::Utc::now(),
            recorded_by_user_id: owner_id,
        },
    )
    .await
    .expect("monitoring event create succeeds");
    assert_eq!(event.event_kind, MonitoringEventKind::Observation);

    let fluid = hms_db::ward::create_fluid_balance_entry(
        &pool,
        NewFluidBalanceEntry {
            id: uuid::Uuid::new_v4(),
            facility_id,
            admission_case_id: admission.id,
            patient_id,
            recorded_at: chrono::Utc::now(),
            intake_ml: 500,
            output_ml: 150,
            recorded_by_user_id: owner_id,
        },
    )
    .await
    .expect("fluid balance create succeeds");
    assert_eq!(fluid.net_ml, 350);

    let stock = hms_db::ward::create_ward_stock_request(
        &pool,
        NewWardStockRequest {
            id: uuid::Uuid::new_v4(),
            facility_id,
            ward_id,
            requested_item: "IV cannula".to_owned(),
            quantity_requested: 10,
            requested_by_user_id: owner_id,
        },
    )
    .await
    .expect("stock request create succeeds");
    assert_eq!(stock.status, WardStockRequestStatus::Requested);
    let approved = hms_db::ward::approve_ward_stock_request(&pool, facility_id, stock.id, owner_id)
        .await
        .expect("approve stock query succeeds")
        .expect("stock request exists");
    assert_eq!(approved.status, WardStockRequestStatus::Approved);
    let fulfilled =
        hms_db::ward::fulfill_ward_stock_request(&pool, facility_id, stock.id, owner_id)
            .await
            .expect("fulfill stock query succeeds")
            .expect("stock request exists");
    assert_eq!(fulfilled.status, WardStockRequestStatus::Fulfilled);

    assert!(
        hms_db::ward::list_patient_vitals(&pool, other_facility, None, None, None, None, 25)
            .await
            .expect("cross-facility vitals list succeeds")
            .is_empty()
    );
    assert!(
        hms_db::ward::list_ward_stock_requests(&pool, other_facility, None, 25)
            .await
            .expect("cross-facility stock list succeeds")
            .is_empty()
    );
}
