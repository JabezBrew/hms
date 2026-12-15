use chrono::{DateTime, Utc};
use hms_db::clinical::{
    patient_chronicle_startup_for_patient, patient_chronicle_timeline, ChronicleTimelineFilters,
    ClinicalCursor,
};
use hms_db::test_support::TestDb;
use serde_json::json;
use uuid::Uuid;

#[tokio::test]
async fn chronicle_note_events_keep_original_time_ties_and_encounter_across_pages() {
    let db = TestDb::hospital().await.unwrap();
    let patient = db
        .scenario("chronicle-ties")
        .registered_patient()
        .await
        .unwrap();
    let facility = db.facility_id();
    let visit = Uuid::new_v4();
    let current = Uuid::new_v4();
    let other = Uuid::new_v4();
    let note = Uuid::new_v4();
    let first = Uuid::new_v4();
    let second = Uuid::new_v4();
    let third = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO visits(id,facility_id,patient_id,status) VALUES($1,$2,$3,'in_consultation')",
    )
    .bind(visit)
    .bind(facility)
    .bind(patient.id)
    .execute(db.pool())
    .await
    .unwrap();
    sqlx::query("INSERT INTO encounters(id,facility_id,patient_id,visit_id,encounter_type,status) VALUES ($1,$3,$4,$5,'inpatient','in_progress'),($2,$3,$4,$5,'outpatient','in_progress')")
        .bind(current).bind(other).bind(facility).bind(patient.id).bind(visit).execute(db.pool()).await.unwrap();
    sqlx::query("INSERT INTO clinical_notes(id,facility_id,patient_id,encounter_id,note_type,title,body,status,version,created_at,updated_at)
        VALUES($1,$2,$3,$4,'doctor_note','Synthetic review','Synthetic final narrative','amended',3,'2026-12-14 12:00Z','2026-12-15 15:00Z')")
        .bind(note).bind(facility).bind(patient.id).bind(current).execute(db.pool()).await.unwrap();
    sqlx::query(
        "INSERT INTO clinical_note_versions(id,note_id,version,body,edit_reason,created_at) VALUES
        ($1,$4,1,'Synthetic original',NULL,'2026-12-14 12:00Z'),
        ($2,$4,2,'Synthetic second','Synthetic first correction','2026-12-15 10:00Z'),
        ($3,$4,3,'Synthetic final narrative','Synthetic second correction','2026-12-15 15:00Z')",
    )
    .bind(first)
    .bind(second)
    .bind(third)
    .bind(note)
    .execute(db.pool())
    .await
    .unwrap();
    // Equal timestamps cross a page. An explicit sibling encounter must not
    // leak through the shared visit, while the visit-only entry stays visible.
    sqlx::query("INSERT INTO chart_entries(id,facility_id,patient_id,encounter_id,visit_id,entry_type,measured_at,value)
        SELECT gen_random_uuid(),$1,$2,CASE WHEN n=1 THEN $3::uuid WHEN n=2 THEN NULL ELSE $4::uuid END,
               $5,'pulse','2026-12-15 12:00Z','72' FROM generate_series(1,24) n")
        .bind(facility).bind(patient.id).bind(other).bind(current).bind(visit).execute(db.pool()).await.unwrap();

    let filters = ChronicleTimelineFilters {
        include_note_previews: true,
        encounter_id: Some(current),
        ..Default::default()
    };
    let (startup, queries) = hms_observability::with_request_query_counter(
        patient_chronicle_startup_for_patient(db.pool(), &patient, 5, 20, None, filters.clone()),
    )
    .await;
    let mut rows = startup.unwrap().timeline_entries;
    assert_eq!(queries, 1);
    assert_eq!(rows.len(), 20);
    let last = rows.last().unwrap();
    let cursor = ClinicalCursor {
        occurred_at: last.occurred_at,
        id: last.entry_id,
    };
    let (next, queries) =
        hms_observability::with_request_query_counter(patient_chronicle_timeline(
            db.pool(),
            facility,
            patient.id,
            Some(cursor),
            20,
            filters.clone(),
        ))
        .await;
    assert_eq!(queries, 1);
    rows.extend(next.unwrap());
    assert_eq!(rows.len(), 26);
    assert!(rows.iter().all(|r| r.encounter_id != Some(other)));
    assert!(rows
        .windows(2)
        .all(|pair| (pair[0].occurred_at, pair[0].entry_id)
            > (pair[1].occurred_at, pair[1].entry_id)));
    assert_eq!(rows[0].entry_id, third);
    assert_eq!(rows[0].data["previous_version_id"], json!(second));
    assert_eq!(rows[0].data["note_id"], json!(note));
    assert_eq!(rows[0].data["version"], 3);
    assert_eq!(rows[24].entry_id, second);
    assert_eq!(rows[24].data["previous_version_id"], json!(first));
    assert_eq!(rows[25].entry_id, note);
    assert_eq!(
        rows[25].occurred_at,
        "2026-12-14T12:00:00Z".parse::<DateTime<Utc>>().unwrap()
    );
    assert!(rows[25].data["preview"]
        .as_str()
        .unwrap()
        .starts_with("Synthetic"));
    assert!(!rows[25]
        .data
        .to_string()
        .contains("Synthetic final narrative"));
    let summary = patient_chronicle_timeline(
        db.pool(),
        facility,
        patient.id,
        None,
        20,
        ChronicleTimelineFilters {
            entry_type: Some("note".into()),
            search: Some("review".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(summary.len(), 3);
    assert!(summary.iter().all(|row| row.data.get("preview").is_none()
        && row.data.get("edit_reason").is_none()
        && row.data.get("previous_version_id").is_none()));

    sqlx::query("INSERT INTO clinical_notes(id,facility_id,patient_id,encounter_id,note_type,title,body,status)
        SELECT gen_random_uuid(),$1,$2,$3,'doctor_note','Brief entry',body,'signed'
        FROM unnest(ARRAY['x','x…','  AB  ']) b(body)")
        .bind(facility).bind(patient.id).bind(current).execute(db.pool()).await.unwrap();
    let brief = patient_chronicle_timeline(
        db.pool(),
        facility,
        patient.id,
        None,
        20,
        ChronicleTimelineFilters {
            entry_type: Some("note".into()),
            search: Some("Brief entry".into()),
            ..filters
        },
    )
    .await
    .unwrap();
    assert_eq!(brief.len(), 3);
    assert!(brief.iter().all(|row| row.data["preview"].is_null()));
}

#[tokio::test]
async fn chronicle_picker_preserves_current_admission_among_more_than_fifty_later_visits() {
    let db = TestDb::hospital().await.unwrap();
    let episode = db
        .scenario("chronicle-long-admission")
        .admission_case_with_available_bed()
        .await
        .unwrap();
    let current = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO encounters(id,facility_id,patient_id,encounter_type,status,started_at)
        VALUES($1,$2,$3,'inpatient','in_progress',now()-interval '60 days')",
    )
    .bind(current)
    .bind(db.facility_id())
    .bind(episode.patient.id)
    .execute(db.pool())
    .await
    .unwrap();
    sqlx::query("UPDATE admission_cases SET status='admitted',encounter_id=$2 WHERE id=$1")
        .bind(episode.admission.id)
        .bind(current)
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO encounters(id,facility_id,patient_id,encounter_type,status,started_at)
        SELECT gen_random_uuid(),$1,$2,'outpatient','in_progress',now()-n*interval '1 day' FROM generate_series(1,55) n")
        .bind(db.facility_id()).bind(episode.patient.id).execute(db.pool()).await.unwrap();
    let startup = patient_chronicle_startup_for_patient(
        db.pool(),
        &episode.patient,
        5,
        20,
        None,
        ChronicleTimelineFilters::default(),
    )
    .await
    .unwrap();
    assert_eq!(startup.encounters.len(), 50);
    let active = startup.active_encounter.unwrap();
    assert_eq!(active.id, current);
    assert_eq!(active.admission.unwrap().admission_id, episode.admission.id);
}
