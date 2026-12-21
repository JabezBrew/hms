use super::admission_moves_contract::MoveFixture;
use crate::support::*;

async fn read(app: &TestApp, actor: &Actor, path: String) -> Value {
    assert_json_status(api_get(app.clone(), actor, path).await, StatusCode::OK).await["data"]
        .clone()
}

async fn post(app: &TestApp, actor: &Actor, path: &str, input: Value) -> axum::response::Response {
    api_post_json(app.clone(), actor, format!("{path}/moves"), input).await
}

async fn review_bed(
    fixture: &MoveFixture,
    actor: &Actor,
    path: &str,
    ward: Uuid,
    bed: Uuid,
) -> (Value, Value) {
    let placement = read(&fixture.app, actor, format!("{path}/placement")).await;
    let destinations = read(
        &fixture.app,
        actor,
        format!("{path}/move-destinations?ward_id={ward}"),
    )
    .await;
    let candidate = destinations
        .as_array()
        .expect("bounded destination list")
        .iter()
        .find(|row| row["bed_id"] == json!(bed))
        .expect("test bed is an available destination");
    let input = json!({
        "client_request_id": Uuid::new_v4(),
        "expected_placement_token": placement["placement_token"],
        "destination_bed_id": bed,
        "expected_destination_token": candidate["candidate_token"],
        "expected_task_membership_token": placement["task_membership_token"],
        "task_policy": "route_all_clear_assignees",
        "reason": "Synthetic reviewed ward move"
    });
    (input, candidate["primary_team_options"].clone())
}

async fn assert_team_conflict(response: axum::response::Response) {
    let result = assert_json_status(response, StatusCode::CONFLICT).await;
    assert_eq!(
        result["error"]["code"],
        "admission_move_primary_team_changed"
    );
}

async fn assert_chronicle_denied(app: &TestApp, actor: &Actor, path: &str) {
    let result = assert_forbidden(api_get(app.clone(), actor, path).await).await;
    assert_eq!(result["error"]["code"], "patient_access_denied");
    assert!(
        result.get("data").is_none(),
        "denial has no clinical payload"
    );
}

#[tokio::test]
async fn reviewed_primary_team_requires_cross_ward_eligibility_and_grants_no_chronicle_access() {
    let fixture = MoveFixture::new().await;
    let app = &fixture.app;
    require_test_care_team(app).await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let owner = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let clinician = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    let assigned = Uuid::new_v4();
    let unconfigured = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO organization_units (id, facility_id, code, name, unit_type)
         VALUES ($1,$3,'SYN-TEAM-ALLOCATED','Synthetic receiving department','department'),
                ($2,$3,'SYN-TEAM-UNCONFIGURED','Synthetic unconfigured department','department')",
    )
    .bind(assigned)
    .bind(unconfigured)
    .bind(facility)
    .execute(&pool)
    .await
    .expect("isolated departments insert");
    sqlx::query(
        "INSERT INTO ward_clinical_team_allocations
             (facility_id, ward_id, organization_unit_id, configured_by_user_id)
         VALUES ($1,$2,$4,$5),($1,$3,$4,$5)",
    )
    .bind(facility)
    .bind(fixture.source)
    .bind(fixture.destination)
    .bind(assigned)
    .bind(owner)
    .execute(&pool)
    .await
    .expect("explicit configuration allocates the department to both wards");

    let same_ward_bed = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO beds (id, facility_id, ward_id, bed_code, status)
         VALUES ($1,$2,$3,'SYN-TEAM-SAME-WARD','available')",
    )
    .bind(same_ward_bed)
    .bind(facility)
    .bind(fixture.source)
    .execute(&pool)
    .await
    .expect("same ward has an eligible available bed");
    let destination_bed: Uuid = sqlx::query_scalar(
        "SELECT id FROM beds WHERE facility_id=$1 AND ward_id=$2 AND bed_code='SYN-MOVE-B'",
    )
    .bind(facility)
    .bind(fixture.destination)
    .fetch_one(&pool)
    .await
    .expect("cross ward destination bed loads");

    let practitioner =
        create_test_practitioner_for_user(app, clinician, "SYN-TEAM-STAFF", "SYN-TEAM-LICENSE")
            .await;
    sqlx::query(
        "INSERT INTO department_roster_memberships
            (id, facility_id, department_id, practitioner_id, effective_from, created_by_user_id)
         VALUES (gen_random_uuid(),$1,$2,$3,CURRENT_DATE,$4)",
    )
    .bind(facility)
    .bind(assigned)
    .bind(practitioner)
    .bind(owner)
    .execute(&pool)
    .await
    .expect("clinician has current membership in the receiving department");
    for permission in [
        PermissionCode::PatientDemographicsView,
        PermissionCode::ClinicalDocumentationView,
    ] {
        grant_test_permission(app, clinician, permission).await;
    }
    for feature in [FeatureKey::Patients, FeatureKey::Encounters] {
        grant_test_feature(app, clinician, feature).await;
    }
    grant_test_patient_visibility(app, clinician, PatientDataVisibility::Demographics).await;
    grant_test_patient_visibility(app, clinician, PatientDataVisibility::FullClinical).await;
    let clinician_actor = Actor::login(app, "limited@hms.local").await;

    grant_test_feature(app, owner, FeatureKey::Encounters).await;
    grant_test_permission(app, owner, PermissionCode::EncounterManage).await;
    let owner_actor = Actor::login(app, "owner@hms.local").await;
    let chronicle = format!("/api/v2/patients/{}/chronicle", fixture.patient);
    let path = format!("{chronicle}/admissions/{}", fixture.case);
    assert_chronicle_denied(app, &clinician_actor, &chronicle).await;
    let before = read(app, &owner_actor, format!("{path}/placement")).await;
    assert!(before["primary_team"].is_null());

    let (mut valid, options) = review_bed(
        &fixture,
        &owner_actor,
        &path,
        fixture.destination,
        destination_bed,
    )
    .await;
    let expected_team = json!({"unit_id": assigned, "unit_name": "Synthetic receiving department"});
    assert_eq!(options.as_array().map(Vec::len), Some(1));
    assert!(options[0]["team"] == expected_team);
    let review_token = options[0]["review_token"]
        .as_str()
        .expect("eligible team carries an opaque review token");
    valid["primary_team_review"] = json!({"unit_id": assigned, "expected_token": review_token});

    let (mut same_ward, options) =
        review_bed(&fixture, &owner_actor, &path, fixture.source, same_ward_bed).await;
    assert!(options.is_null() || options.as_array().is_some_and(Vec::is_empty));
    same_ward["primary_team_review"] = valid["primary_team_review"].clone();
    assert_team_conflict(post(app, &owner_actor, &path, same_ward).await).await;

    let mut wrong_team = valid.clone();
    wrong_team["client_request_id"] = json!(Uuid::new_v4());
    wrong_team["primary_team_review"]["unit_id"] = json!(unconfigured);
    assert_team_conflict(post(app, &owner_actor, &path, wrong_team).await).await;
    let unchanged = read(app, &owner_actor, format!("{path}/placement")).await;
    assert!(unchanged["placement_token"] == before["placement_token"]);
    assert!(unchanged["primary_team"].is_null());

    let receipt = assert_json_status(
        post(app, &owner_actor, &path, valid.clone()).await,
        StatusCode::OK,
    )
    .await;
    let movement = &receipt["data"]["movement"];
    let team_change = &movement["primary_team_change"];
    assert!(team_change["previous"].is_null() && team_change["assigned"] == expected_team);
    let request_id = valid["client_request_id"].as_str().expect("request ID");
    let saved = read(
        app,
        &owner_actor,
        format!("{path}/move-requests/{request_id}"),
    )
    .await;
    assert!(saved["movement"] == *movement);
    let current = read(app, &owner_actor, format!("{path}/placement")).await;
    assert!(
        current["primary_team"] == expected_team && current["bed_id"] == json!(destination_bed)
    );
    let effect_counts: (i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM admission_moves WHERE admission_case_id=$1),
                (SELECT count(*) FROM admission_primary_team_changes WHERE admission_case_id=$1)",
    )
    .bind(fixture.case)
    .fetch_one(&pool)
    .await
    .expect("committed move and team evidence counts load");
    assert_eq!(effect_counts, (1, 1));

    assert_chronicle_denied(app, &clinician_actor, &chronicle).await;
    sqlx::query(
        "INSERT INTO patient_contexts (id, facility_id, user_id, patient_id, context_kind)
         VALUES (gen_random_uuid(),$1,$2,$3,'assigned')",
    )
    .bind(facility)
    .bind(clinician)
    .bind(fixture.patient)
    .execute(&pool)
    .await
    .expect("independent direct patient relationship inserts");
    assert_eq!(
        api_get(app.clone(), &clinician_actor, chronicle)
            .await
            .status(),
        StatusCode::OK,
        "the same clinician can read Chronicle after an independent relationship"
    );
}

async fn write_allocation(
    app: &TestApp,
    actor: &Actor,
    path: &str,
    input: &Value,
    status: StatusCode,
) -> Value {
    assert_json_status(
        api_post_json(app.clone(), actor, path, input.clone()).await,
        status,
    )
    .await
}

#[tokio::test]
async fn ward_primary_team_allocation_retains_actor_and_ward_bound_receipts_without_patient_access()
{
    let fixture = MoveFixture::new().await;
    let app = &fixture.app;
    require_test_care_team(app).await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let other_id = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    let unit = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO organization_units (id,facility_id,code,name,unit_type)
         VALUES ($1,$2,'SYN-ALLOCATION-ADMIN','Synthetic allocation department','department')",
    )
    .bind(unit)
    .bind(facility)
    .execute(&pool)
    .await
    .expect("unallocated local department is available for explicit configuration");

    for feature in [
        FeatureKey::Admin,
        FeatureKey::Patients,
        FeatureKey::Encounters,
    ] {
        grant_test_feature(app, other_id, feature).await;
    }
    for permission in [
        PermissionCode::PatientDemographicsView,
        PermissionCode::ClinicalDocumentationView,
    ] {
        grant_test_permission(app, other_id, permission).await;
    }
    grant_test_patient_visibility(app, other_id, PatientDataVisibility::Demographics).await;
    grant_test_patient_visibility(app, other_id, PatientDataVisibility::FullClinical).await;
    hms_db::admin::create_permission_assignment(
        &pool,
        hms_db::admin::NewPermissionAssignment {
            facility_id: facility,
            grantee_user_id: other_id,
            permission_code: PermissionCode::AdminAuthorityManage,
            scope_type: "facility".into(),
            scope_id: None,
            granted_by_user_id: owner_id,
            starts_at: Utc::now() - Duration::minutes(1),
            ends_at: None,
            reason_code: "temporary_cover".into(),
        },
        None,
    )
    .await
    .expect("second actor is independently authorized to administer allocations");
    enroll_owner_test_passkey(app).await;
    enroll_test_passkey(app, other_id).await;
    let owner = Actor::login(app, "owner@hms.local").await;
    let other = Actor::login(app, "limited@hms.local").await;

    let path = format!("/api/v2/wards/{}/primary-team-allocations", fixture.source);
    let other_ward = format!(
        "/api/v2/wards/{}/primary-team-allocations",
        fixture.destination
    );
    let listing = format!("{path}?search=SYN-ALLOCATION-ADMIN");
    let chronicle = format!("/api/v2/patients/{}/chronicle", fixture.patient);
    assert_chronicle_denied(app, &other, &chronicle).await;
    let options = read(app, &other, listing.clone()).await;
    assert_eq!(options.as_array().map(Vec::len), Some(1));
    assert_eq!(options[0]["team"]["unit_id"], json!(unit));
    assert_eq!(options[0]["eligible"], true);
    assert!(options[0]["allocation"].is_null());

    let create_id = Uuid::new_v4();
    let create = json!({
        "client_request_id": create_id,
        "unit_id": unit,
        "expected_unit_version": options[0]["unit_version"],
        "expected_allocation_version": null,
        "enabled": true
    });
    let created =
        write_allocation(app, &owner, &path, &create, StatusCode::OK).await["data"].clone();
    assert_eq!(created["ward_id"], json!(fixture.source));
    assert_eq!(created["team"], options[0]["team"]);
    assert_eq!(created["reviewed_input"], create);
    assert!(created["previous"].is_null());
    assert_eq!(created["allocation"]["enabled"], true);
    assert_eq!(created["allocation"]["version"], 1);
    assert_eq!(
        created["allocation"]["configured_by_user_id"],
        json!(owner_id)
    );
    assert_eq!(created["recorded_by_user_id"], json!(owner_id));
    assert_chronicle_denied(app, &other, &chronicle).await;

    let create_receipt = format!("{path}/requests/{create_id}");
    for (actor, receipt_path) in [
        (&other, create_receipt.clone()),
        (&owner, format!("{other_ward}/requests/{create_id}")),
    ] {
        let denied = assert_json_status(
            api_get(app.clone(), actor, receipt_path).await,
            StatusCode::NOT_FOUND,
        )
        .await;
        assert_eq!(denied["error"]["code"], "primary_team_allocation_not_found");
        assert!(denied.get("data").is_none());
    }
    for (actor, request_path) in [(&other, path.as_str()), (&owner, other_ward.as_str())] {
        let denied =
            write_allocation(app, actor, request_path, &create, StatusCode::CONFLICT).await;
        assert_eq!(
            denied["error"]["code"],
            "primary_team_allocation_request_conflict"
        );
        assert!(denied.get("data").is_none());
    }

    let mut stale = create.clone();
    stale["client_request_id"] = json!(Uuid::new_v4());
    stale["enabled"] = json!(false);
    let conflict = write_allocation(app, &other, &path, &stale, StatusCode::CONFLICT).await;
    assert_eq!(conflict["error"]["code"], "primary_team_allocation_changed");

    let retire_id = Uuid::new_v4();
    let retire = json!({
        "client_request_id": retire_id,
        "unit_id": unit,
        "expected_unit_version": options[0]["unit_version"],
        "expected_allocation_version": created["allocation"]["version"],
        "enabled": false
    });
    let retired =
        write_allocation(app, &other, &path, &retire, StatusCode::OK).await["data"].clone();
    assert_eq!(retired["reviewed_input"], retire);
    assert_eq!(retired["previous"], created["allocation"]);
    assert_eq!(retired["allocation"]["enabled"], false);
    assert_eq!(retired["allocation"]["version"], 2);
    assert_eq!(
        retired["allocation"]["configured_by_user_id"],
        json!(other_id)
    );
    assert_eq!(retired["recorded_by_user_id"], json!(other_id));
    assert_eq!(
        read(app, &other, format!("{path}/requests/{retire_id}")).await,
        retired
    );
    assert_eq!(read(app, &owner, create_receipt).await, created);
    assert_eq!(
        write_allocation(app, &owner, &path, &create, StatusCode::OK).await["data"],
        created
    );
    assert_eq!(
        read(app, &owner, listing).await[0]["allocation"],
        retired["allocation"]
    );
    assert_chronicle_denied(app, &other, &chronicle).await;

    let durable: (i64, i64, i64) = sqlx::query_as(
        "SELECT
           (SELECT count(*) FROM ward_clinical_team_allocations
            WHERE facility_id=$1 AND organization_unit_id=$2),
           (SELECT count(*) FROM ward_clinical_team_allocation_commands
            WHERE facility_id=$1 AND organization_unit_id=$2),
           (SELECT count(*) FROM audit_events WHERE facility_id=$1 AND resource_id=$3
            AND event_type='ward.clinical_team_allocation.reviewed')",
    )
    .bind(facility)
    .bind(unit)
    .bind(fixture.source)
    .fetch_one(&pool)
    .await
    .expect("one current allocation and two reviewed commands remain");
    assert_eq!(durable, (1, 2, 2));
}
