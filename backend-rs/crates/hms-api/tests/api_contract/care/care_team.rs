use super::*;

#[tokio::test]
async fn encounter_care_team_requires_active_local_participants_and_filters_foreign_history() {
    let app = app().await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let inactive_id = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    let foreign_facility = Uuid::new_v4();
    let foreign_id = Uuid::new_v4();
    grant_test_patient_visibility(&app, owner_id, PatientDataVisibility::FullClinical).await;
    let owner = Actor::login(&app, "owner@hms.local").await;

    sqlx::query("UPDATE users SET is_active = FALSE WHERE id = $1 AND facility_id = $2")
        .bind(inactive_id)
        .bind(facility)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO facilities(id,code,name,deployment_profile) SELECT $1,'care-team-foreign','Synthetic other facility',deployment_profile FROM facilities WHERE id=$2")
        .bind(foreign_facility)
        .bind(facility)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO users(id,facility_id,email,display_name,password_hash) VALUES($1,$2,'synthetic-assignee@example.test','Synthetic foreign participant','unused')")
        .bind(foreign_id)
        .bind(foreign_facility)
        .execute(&pool)
        .await
        .unwrap();

    let patient = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            "/api/v2/patients",
            json!({"first_name":"Synthetic", "last_name":"Team Test", "date_of_birth":"1990-02-01", "sex":"female"}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let patient: Uuid = patient["data"]["id"].as_str().unwrap().parse().unwrap();
    sqlx::query("INSERT INTO patient_contexts(id,facility_id,user_id,patient_id,context_kind) VALUES(gen_random_uuid(),$1,$2,$3,'assigned')")
        .bind(facility)
        .bind(owner_id)
        .bind(patient)
        .execute(&pool)
        .await
        .unwrap();
    let encounter = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            "/api/v2/encounters",
            json!({"patient_id": patient, "encounter_type": "outpatient"}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let encounter: Uuid = encounter["data"]["id"].as_str().unwrap().parse().unwrap();
    let path = format!("/api/v2/encounters/{encounter}/care-team");
    for invalid in [foreign_id, inactive_id, Uuid::new_v4()] {
        let rejected = assert_json_status(
            api_post_json(
                app.clone(),
                &owner,
                path.as_str(),
                json!({"user_id": invalid, "role": "nurse"}),
            )
            .await,
            StatusCode::NOT_FOUND,
        )
        .await;
        assert_eq!(rejected["error"]["code"], "care_team_participant_not_found");
    }
    let own_assignment = json!({"user_id": owner_id, "role": "primary_clinician"});
    let recorded = assert_json_status(
        api_post_json(app.clone(), &owner, path.as_str(), own_assignment.clone()).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(recorded["data"]["role"], "primary_clinician");
    assert_eq!(recorded["data"]["user_id"], owner_id.to_string());
    let replay = assert_json_status(
        api_post_json(app.clone(), &owner, path.as_str(), own_assignment).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(replay["data"], recorded["data"]);
    let assignments: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM encounter_care_team_assignments WHERE encounter_id = $1",
    )
    .bind(encounter)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(assignments, 1);

    // Old persistence accepted these rows. Keep local history while hiding foreign identities.
    for user in [foreign_id, inactive_id] {
        sqlx::query("INSERT INTO encounter_care_team_assignments(id,encounter_id,user_id,role,is_active) VALUES($1,$2,$3,'nurse',TRUE)")
            .bind(Uuid::new_v4())
            .bind(encounter)
            .bind(user)
            .execute(&pool)
            .await
            .unwrap();
    }
    let list = assert_json_status(api_get(app.clone(), &owner, path).await, StatusCode::OK).await;
    let assignments = list["data"].as_array().unwrap();
    assert_eq!(assignments.len(), 2);
    assert!(assignments
        .iter()
        .any(|assignment| assignment["user_id"] == inactive_id.to_string()));
    assert!(!assignments
        .iter()
        .any(|assignment| assignment["user_id"] == foreign_id.to_string()));

    let chronicle = assert_json_status(
        api_get(app, &owner, format!("/api/v2/patients/{patient}/chronicle")).await,
        StatusCode::OK,
    )
    .await;
    let active_team = chronicle["data"]["care_team"].as_array().unwrap();
    assert_eq!(active_team.len(), 1);
    assert_eq!(active_team[0]["user_id"], owner_id.to_string());
}
