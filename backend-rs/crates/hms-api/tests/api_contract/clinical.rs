use super::*;

// Reconstruct historical evidence without a live chart publishing surface.
#[allow(clippy::too_many_arguments)]
async fn legacy_assignment(
    pool: &sqlx::PgPool,
    facility: Uuid,
    owner: Uuid,
    patient: Uuid,
    admission: Option<Uuid>,
    template: Uuid,
    assignment: Uuid,
    schema: Value,
) {
    let scope = if admission.is_some() {
        "admission"
    } else {
        "patient"
    };
    let mut tx = pool.begin().await.unwrap();
    sqlx::query(
        "INSERT INTO configured_chart_templates (facility_id,id,current_version) VALUES($1,$2,1)",
    )
    .bind(facility)
    .bind(template)
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query("INSERT INTO configured_chart_template_versions (facility_id,template_id,version,scope,active,schema,published_by,client_request_id,published_at) VALUES($1,$2,1,$3,true,$4,$5,gen_random_uuid(),now())")
        .bind(facility).bind(template).bind(scope).bind(schema).bind(owner).execute(&mut *tx).await.unwrap();
    sqlx::query("INSERT INTO configured_chart_assignments(facility_id,id,patient_id,template_id,template_version,scope,admission_id,status,version,created_by) VALUES($1,$2,$3,$4,1,$5,$6,'active',1,$7)")
        .bind(facility).bind(assignment).bind(patient).bind(template).bind(scope).bind(admission).bind(owner).execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
}

async fn assert_chart_receipt_expires_while_waiting(
    app: &TestApp,
    reader: &Actor,
    (recipient, owner): (Uuid, Uuid),
    patient: Uuid,
    receipt_path: &str,
    permission: PermissionCode,
    delegated: bool,
) {
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let permission = hms_db::codec::encode(permission).unwrap();
    let versions: (i64, i64) =
        sqlx::query_as("SELECT session_version,permission_version FROM users WHERE id=$1")
            .bind(recipient)
            .fetch_one(&pool)
            .await
            .unwrap();
    let mut gate = pool.begin().await.unwrap();
    let blocker: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut *gate)
        .await
        .unwrap();
    sqlx::query("SELECT id FROM patients WHERE facility_id=$1 AND id=$2 FOR UPDATE")
        .bind(facility)
        .bind(patient)
        .fetch_one(&mut *gate)
        .await
        .unwrap();

    // Set up the sole temporary grant without altering the session. The grant
    // itself remains unchanged throughout the measured receipt request.
    sqlx::query("DELETE FROM user_permissions WHERE user_id=$1 AND permission_code=$2")
        .bind(recipient)
        .bind(&permission)
        .execute(&pool)
        .await
        .unwrap();
    let statement = if delegated {
        "WITH point AS MATERIALIZED(SELECT clock_timestamp() at)
         INSERT INTO delegations(id,facility_id,delegator_user_id,delegate_user_id,permission_code,
                                 starts_at,ends_at,status,reason)
         SELECT gen_random_uuid(),$1,$2,$3,$4,point.at-interval '1 minute',point.at+interval '4 seconds',
                'active','Synthetic chart receipt proof' FROM point RETURNING ends_at"
    } else {
        "WITH point AS MATERIALIZED(SELECT clock_timestamp() at)
         INSERT INTO permission_assignments(id,facility_id,granted_by_user_id,grantee_user_id,
                                             permission_code,scope_type,starts_at,ends_at,status)
         SELECT gen_random_uuid(),$1,$2,$3,$4,'facility',point.at-interval '1 minute',point.at+interval '4 seconds',
                'active' FROM point RETURNING ends_at"
    };
    let expires_at: chrono::DateTime<Utc> = sqlx::query_scalar(statement)
        .bind(facility)
        .bind(owner)
        .bind(recipient)
        .bind(&permission)
        .fetch_one(&pool)
        .await
        .unwrap();
    let reader = reader.clone();
    let receipt_path = receipt_path.to_owned();
    let pending_app = app.clone();
    let pending = tokio::spawn(async move { api_get(pending_app, &reader, receipt_path).await });
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        loop {
            let waiting: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
                   AND $1=ANY(pg_blocking_pids(pid)) AND query ILIKE '%FROM patients%FOR SHARE%')",
            )
            .bind(blocker)
            .fetch_one(&pool)
            .await
            .unwrap();
            if waiting {
                break;
            }
            assert!(
                !pending.is_finished(),
                "authorized receipt reaches the held patient"
            );
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("receipt began before expiry and reached the real patient lock");
    let remaining: i64 = sqlx::query_scalar(
        "SELECT CEIL(EXTRACT(EPOCH FROM ($1::timestamptz-clock_timestamp()))*1000)::bigint",
    )
    .bind(expires_at)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(
        remaining > 0,
        "the only grant is live while the receipt waits"
    );
    tokio::time::sleep(std::time::Duration::from_millis(remaining as u64 + 25)).await;
    gate.rollback().await.unwrap();
    let denied = pending.await.unwrap();
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    let body = json_body(denied).await;
    assert_eq!(body["error"]["code"], "configured_chart_access_denied");
    assert!(body.get("data").is_none());
    let after: (i64, i64) =
        sqlx::query_as("SELECT session_version,permission_version FROM users WHERE id=$1")
            .bind(recipient)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        after, versions,
        "natural expiry did not revoke or version the session"
    );

    // Restore the permanent fixture before the next authority branch.
    sqlx::query("INSERT INTO user_permissions(user_id,permission_code) VALUES ($1,$2)")
        .bind(recipient)
        .bind(&permission)
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn configured_admission_chart_requires_the_current_ward_for_critical_publication() {
    let app = app_with_expiry_wait().await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let owner = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let clinician = Uuid::new_v4();
    let email = format!("chart-clinician-{}@hms.local", clinician.simple());
    sqlx::query("INSERT INTO users(id,facility_id,email,display_name,password_hash) SELECT $1,facility_id,$2,'Synthetic chart clinician',password_hash FROM users WHERE id=$3")
        .bind(clinician).bind(&email).bind(owner).execute(&pool).await.unwrap();
    for permission in [
        PermissionCode::ClinicalDocumentationView,
        PermissionCode::ClinicalDocumentationManage,
        PermissionCode::PatientDemographicsView,
    ] {
        grant_test_permission(&app, clinician, permission).await;
    }
    for feature in [FeatureKey::Patients, FeatureKey::Encounters] {
        grant_test_feature(&app, clinician, feature).await;
    }
    for visibility in [
        PatientDataVisibility::Demographics,
        PatientDataVisibility::FullClinical,
    ] {
        grant_test_patient_visibility(&app, clinician, visibility).await;
        grant_test_patient_visibility(&app, owner, visibility).await;
    }
    let patient = hms_db::patients::create_patient(
        &pool,
        hms_db::patients::NewPatient {
            id: Uuid::new_v4(),
            facility_id: facility,
            created_by_user_id: owner,
            request_id: None,
            patient_code: "SYN-CONFIGURED-CHART".into(),
            first_name: "Synthetic".into(),
            last_name: "Chart Fixture".into(),
            date_of_birth: chrono::NaiveDate::from_ymd_opt(1990, 1, 1).unwrap(),
            sex: hms_domain::patients::Sex::Female,
            duplicate_override: None,
        },
    )
    .await
    .unwrap()
    .id;
    for user in [owner, clinician] {
        sqlx::query("INSERT INTO patient_contexts(id,facility_id,user_id,patient_id,context_kind) VALUES(gen_random_uuid(),$1,$2,$3,'inpatient') ON CONFLICT DO NOTHING")
            .bind(facility).bind(user).bind(patient).execute(&pool).await.unwrap();
    }
    let ward: Uuid =
        sqlx::query_scalar("SELECT id FROM wards WHERE facility_id=$1 AND status='active' LIMIT 1")
            .bind(facility)
            .fetch_one(&pool)
            .await
            .unwrap();
    let admission = Uuid::new_v4();
    sqlx::query("INSERT INTO admission_cases(id,facility_id,patient_id,ward_id,status,admitted_at) VALUES($1,$2,$3,$4,'admitted',clock_timestamp()-interval '15 minutes')")
        .bind(admission).bind(facility).bind(patient).bind(ward).execute(&pool).await.unwrap();
    let owner_auth = Actor::login(&app, "owner@hms.local").await.bearer();
    let clinician_auth = Actor::login(&app, &email).await.bearer();
    let call = |auth: &str, method: Method, uri: String, input: Value| {
        app.clone().oneshot(
            Request::builder()
                .method(method)
                .uri(uri)
                .header(AUTHORIZATION, auth)
                .header("content-type", "application/json")
                .body(Body::from(input.to_string()))
                .unwrap(),
        )
    };
    // An existing chart with a critical field retains its pinned interpretation.
    let template = Uuid::new_v4();
    let assignment = Uuid::new_v4();
    legacy_assignment(&pool,facility,owner,patient,Some(admission),template,assignment,
        json!({"title":"Synthetic admission chart","scope":"admission","fields":[
            {"key":"reading","label":"Reading","required":true,"rule":{"kind":"numeric","bounds":{"critical_high":20}}}
        ]})).await;
    let template = Uuid::from_u128(0x7932be1a_7c8a_4c07_847a_7ed5a3110007);
    let directory = format!("/api/v2/patients/{patient}/clinical/configured-charts");
    let assign = json!({"client_request_id":Uuid::new_v4(),"template_id":template,"template_version":1,"admission_id":admission,"interval_minutes":120});
    let forbidden = call(
        &clinician_auth,
        Method::POST,
        directory.clone(),
        assign.clone(),
    )
    .await
    .unwrap();
    assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);
    for _ in 0..2 {
        let started = call(&owner_auth, Method::POST, directory.clone(), assign.clone())
            .await
            .unwrap();
        assert_eq!(started.status(), StatusCode::OK);
        let body = json_body(started).await;
        assert_eq!(body["data"]["interval_minutes"], 120);
        assert_eq!(body["data"]["template"]["schema"]["title"], "Wound care");
    }
    let mut duplicate = assign.clone();
    duplicate["client_request_id"] = json!(Uuid::new_v4());
    assert_eq!(
        call(&owner_auth, Method::POST, directory.clone(), duplicate)
            .await
            .unwrap()
            .status(),
        StatusCode::CONFLICT
    );
    let reschedule = json!({"client_request_id":Uuid::new_v4(),"expected_version":1,"status":"active","interval_minutes":240});
    let schedule_path = format!(
        "{directory}/{}",
        assign["client_request_id"].as_str().unwrap()
    );
    for _ in 0..2 {
        let response = call(
            &owner_auth,
            Method::PATCH,
            schedule_path.clone(),
            reschedule.clone(),
        )
        .await
        .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(json_body(response).await["data"]["interval_minutes"], 240);
    }
    let detail = format!("{directory}/{assignment}");
    assert_eq!(
        call(&clinician_auth, Method::GET, detail.clone(), json!(null))
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    let observations = format!("{detail}/observations");
    let observation = Uuid::new_v4();
    let command = json!({"client_request_id":observation,"assignment_version":1,"measured_at":Utc::now()-Duration::minutes(1),"values":{"reading":{"kind":"number","value":50}}});
    assert_eq!(
        call(
            &clinician_auth,
            Method::POST,
            observations.clone(),
            command.clone()
        )
        .await
        .unwrap()
        .status(),
        StatusCode::FORBIDDEN
    );
    for _ in 0..2 {
        assert_eq!(
            call(
                &owner_auth,
                Method::POST,
                observations.clone(),
                command.clone()
            )
            .await
            .unwrap()
            .status(),
            StatusCode::OK
        );
    }
    let alerts: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM nursing_alerts WHERE facility_id=$1 AND admission_case_id=$2 AND patient_id=$3 AND severity='critical'")
        .bind(facility).bind(admission).bind(patient).fetch_all(&pool).await.unwrap();
    assert_eq!(alerts.len(), 1);
    assert_ne!(alerts[0], observation);
    let pause = json!({"client_request_id":Uuid::new_v4(),"expected_version":1,"status":"paused"});
    assert_eq!(
        call(&owner_auth, Method::PATCH, detail.clone(), pause)
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    let resume = json!({"client_request_id":Uuid::new_v4(),"expected_version":2,"status":"active"});
    assert_eq!(
        call(&clinician_auth, Method::PATCH, detail, resume)
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );

    grant_test_permission(&app, clinician, PermissionCode::WardBoardViewAll).await;
    let reader = Actor::login(&app, &email).await;
    let owned = Uuid::new_v4();
    let assigned = api_post_json(
        app.clone(),
        &reader,
        &directory,
        json!({
            "client_request_id": owned, "template_id": Uuid::from_u128(0x7932be1a_7c8a_4c07_847a_7ed5a3110008), "template_version": 1, "interval_minutes":60,
            "admission_id": admission,
        }),
    )
    .await;
    assert_eq!(assigned.status(), StatusCode::OK);
    let neuro_path = format!("{directory}/{owned}/observations");
    let assessment = json!({
        "client_request_id":Uuid::new_v4(), "assignment_version":1,
        "measured_at":Utc::now()-Duration::minutes(1),
        "values":{
            "eyes":{"kind":"text","value":"4"},
            "verbal":{"kind":"text","value":"Not testable"},
            "motor":{"kind":"text","value":"6"}
        }
    });
    for _ in 0..2 {
        let recorded = api_post_json(app.clone(), &reader, &neuro_path, assessment.clone()).await;
        assert_eq!(recorded.status(), StatusCode::OK);
    }
    let history = json_body(api_get(app.clone(), &reader, &neuro_path).await).await;
    assert_eq!(history["data"].as_array().unwrap().len(), 1);
    assert_eq!(history["data"][0]["values"], assessment["values"]);
    let pain = Uuid::new_v4();
    let scheduled = api_post_json(
        app.clone(),
        &reader,
        &directory,
        json!({
            "client_request_id":pain, "template_id":Uuid::from_u128(0x7932be1a_7c8a_4c07_847a_7ed5a3110002),
            "template_version":1, "interval_minutes":0, "admission_id":admission,
        }),
    )
    .await;
    assert_eq!(scheduled.status(), StatusCode::OK);
    let duplicate = api_post_json(
        app.clone(),
        &reader,
        &format!("{directory}/{pain}/observations"),
        json!({
            "client_request_id":Uuid::new_v4(), "assignment_version":1,
            "measured_at":Utc::now()-Duration::minutes(1),
            "values":{"pain_score":{"kind":"number","value":2}}
        }),
    )
    .await;
    assert_eq!(duplicate.status(), StatusCode::BAD_REQUEST);
    let receipt = format!("{directory}/command-requests/assignment/{owned}");
    assert_eq!(
        api_get(app.clone(), &reader, &receipt).await.status(),
        StatusCode::OK
    );
    assert_chart_receipt_expires_while_waiting(
        &app,
        &reader,
        (clinician, owner),
        patient,
        &receipt,
        PermissionCode::ClinicalDocumentationManage,
        true,
    )
    .await;
    assert_chart_receipt_expires_while_waiting(
        &app,
        &reader,
        (clinician, owner),
        patient,
        &receipt,
        PermissionCode::WardBoardViewAll,
        false,
    )
    .await;
    assert_eq!(
        api_get(app.clone(), &reader, &receipt).await.status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn configured_chart_keeps_published_schema_observations_and_trends_patient_scoped() {
    let app = app().await;
    let owner = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    grant_test_patient_visibility(&app, owner, PatientDataVisibility::FullClinical).await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    let patient = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO patients (id, facility_id, patient_code, first_name, last_name, date_of_birth,
                               sex, status, record_status, vital_status)
         VALUES ($1,$2,$3,'Synthetic','Chart Recovery','2000-01-01','other','active','registered','presumed_alive')",
    )
    .bind(patient)
    .bind(facility)
    .bind(format!("SYN-CHART-{}", patient.simple()))
    .execute(&pool)
    .await
    .unwrap();
    let other_patient: Uuid = sqlx::query_scalar(
        "SELECT id FROM patients WHERE facility_id=$1 AND id<>$2 AND record_status='registered'
           AND vital_status<>'deceased' ORDER BY id LIMIT 1",
    )
    .bind(facility)
    .bind(patient)
    .fetch_one(&pool)
    .await
    .unwrap();
    for scoped_patient in [patient, other_patient] {
        sqlx::query("INSERT INTO patient_contexts(id,facility_id,user_id,patient_id,context_kind) VALUES(gen_random_uuid(),$1,$2,$3,'recent') ON CONFLICT DO NOTHING")
            .bind(facility).bind(owner).bind(scoped_patient).execute(&pool).await.unwrap();
    }
    let auth = Actor::login(&app, "owner@hms.local").await.bearer();
    let call = |method: Method, uri: String, body: serde_json::Value| {
        app.clone().oneshot(
            Request::builder()
                .method(method)
                .uri(uri)
                .header(AUTHORIZATION, auth.clone())
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
    };
    let chart = Uuid::new_v4();
    let template = format!("/api/v2/clinical/configured-chart-templates/{chart}");
    let schema = json!({"title":"Synthetic monitoring", "scope":"patient", "fields":[
        {"key":"intake", "label":"Intake", "required":true, "rule":{"kind":"numeric", "bounds":{"min":0,"unit":"mL"}}},
        {"key":"output", "label":"Output", "required":true, "rule":{"kind":"numeric", "bounds":{"min":0,"unit":"mL"}}},
        {"key":"balance", "label":"Balance", "required":true, "rule":{"kind":"calculated", "bounds":{"unit":"mL","critical_high":50}, "terms":[{"field":"intake","subtract":false},{"field":"output","subtract":true}]}},
        {"key":"precise", "label":"Precise measurement", "required":false, "rule":{"kind":"numeric","bounds":{}}},
        {"key":"pair", "label":"Paired precision", "required":false, "rule":{"kind":"paired","components":[
            {"key":"first","label":"First","bounds":{}},
            {"key":"second","label":"Second","bounds":{}}
        ]}},
    ]});
    let response = call(Method::PUT, template, json!({})).await.unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let directory = format!("/api/v2/patients/{patient}/clinical/configured-charts");
    let assignment = Uuid::new_v4();
    legacy_assignment(
        &pool,
        facility,
        owner,
        patient,
        None,
        chart,
        assignment,
        schema.clone(),
    )
    .await;
    let denied=call(Method::POST,directory.clone(),json!({"client_request_id":Uuid::new_v4(),"template_id":chart,"template_version":1,"interval_minutes":0})).await.unwrap();
    assert_eq!(denied.status(), StatusCode::NOT_FOUND);
    let observation_id = Uuid::new_v4();
    let measurement = chrono::Utc::now() - chrono::Duration::minutes(1);
    let detail = format!("{directory}/{assignment}");
    let observations = format!("{detail}/observations");
    let precise = 1801.4991239876542_f64;
    let observation = json!({
        "client_request_id":observation_id,"assignment_version":1,"measured_at":measurement,
        "values":{
            "intake":{"kind":"number","value":90},
            "output":{"kind":"number","value":20},
            "precise":{"kind":"number","value":precise},
            "pair":{"kind":"paired","value":{"first":precise,"second":3}},
        }
    });
    assert!(observation.to_string().contains("1801.4991239876542"));
    for _ in 0..2 {
        let response = call(Method::POST, observations.clone(), observation.clone())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let saved = json_body(response).await;
        assert_eq!(
            saved["data"]["values"]["balance"]["value"].as_f64(),
            Some(70.0)
        );
        assert_eq!(saved["data"]["critical_fields"], json!(["balance"]));
    }
    let persisted: (String, String) = sqlx::query_as(
        "SELECT observation_values #>> '{precise,value}', observation_values #>> '{pair,value,first}'
         FROM configured_chart_observations WHERE facility_id=$1 AND id=$2",
    )
    .bind(facility)
    .bind(observation_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        persisted,
        ("1801.4991239876542".into(), "1801.4991239876542".into())
    );
    let response = call(Method::GET, observations.clone(), json!(null))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        json_body(response).await["data"].as_array().unwrap().len(),
        1
    );

    let response = call(
        Method::GET,
        format!(
            "{detail}/trend?field=balance&start=2026-01-01T00:00:00Z&before=2026-01-02T00:00:00Z"
        ),
        json!(null),
    )
    .await
    .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let start = (measurement - chrono::Duration::hours(1))
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let before = (measurement + chrono::Duration::hours(1))
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let response = call(
        Method::GET,
        format!("{detail}/trend?field=balance&start={start}&before={before}"),
        json!(null),
    )
    .await
    .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let point = &json_body(response).await["data"][0];
    assert_eq!(point["value"].as_f64(), Some(70.0));
    assert_eq!(point["unit"], "mL");

    let response = call(
        Method::GET,
        format!("/api/v2/patients/{other_patient}/clinical/configured-charts/{assignment}"),
        json!(null),
    )
    .await
    .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let transition = Uuid::new_v4();
    let response = call(
        Method::PATCH,
        detail.clone(),
        json!({"client_request_id":transition,"expected_version":1,"status":"paused"}),
    )
    .await
    .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let mut new_observation = observation.clone();
    new_observation["client_request_id"] = json!(Uuid::new_v4());
    new_observation["assignment_version"] = json!(2);
    let response = call(Method::POST, observations, new_observation)
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);

    let invalid_reasons = [
        ("completed", "Synthetic unrelated reason".to_owned()),
        ("discontinued", "\t\n\u{2003}".to_owned()),
        ("discontinued", "a".repeat(1001)),
    ];
    for (status, reason) in invalid_reasons {
        let failed = call(
            Method::PATCH,
            detail.clone(),
            json!({"client_request_id":Uuid::new_v4(),"expected_version":2,"status":status,"discontinuation_reason":reason}),
        )
        .await
        .unwrap();
        assert_eq!(failed.status(), StatusCode::BAD_REQUEST);
    }
    let discontinue_request = Uuid::new_v4();
    let reason = "  Synthetic monitoring finished.\nReviewed with the team.  ";
    let discontinue_input = json!({"client_request_id":discontinue_request,"expected_version":2,
        "status":"discontinued","discontinuation_reason":reason});
    let discontinued = call(Method::PATCH, detail.clone(), discontinue_input.clone())
        .await
        .unwrap();
    assert_eq!(discontinued.status(), StatusCode::OK);
    assert_eq!(
        discontinued.headers().get("cache-control").unwrap(),
        "no-store"
    );
    let discontinued = json_body(discontinued).await;
    let evidence = &discontinued["data"]["discontinuation"];
    assert_eq!(evidence["reason"], reason);
    assert_eq!(evidence["changed_by"], json!(owner));
    let current = call(Method::GET, detail.clone(), json!(null))
        .await
        .unwrap();
    assert_eq!(current.status(), StatusCode::OK);
    assert_eq!(current.headers().get("cache-control").unwrap(), "no-store");
    assert_eq!(json_body(current).await, discontinued);
    let replay = call(Method::PATCH, detail.clone(), discontinue_input.clone())
        .await
        .unwrap();
    assert_eq!(replay.status(), StatusCode::OK);
    assert_eq!(json_body(replay).await, discontinued);
    let mut altered = discontinue_input;
    altered["discontinuation_reason"] = json!(reason.trim());
    let conflict = call(Method::PATCH, detail.clone(), altered).await.unwrap();
    assert_eq!(conflict.status(), StatusCode::CONFLICT);

    let disposition_receipt =
        format!("{directory}/command-requests/transition/{discontinue_request}");
    let receipt = call(Method::GET, disposition_receipt.clone(), json!(null))
        .await
        .unwrap();
    assert_eq!(receipt.status(), StatusCode::OK);
    let receipt = json_body(receipt).await;
    let command = &receipt["data"]["command"];
    assert_eq!(command["reviewed_input"]["discontinuation_reason"], reason);
    assert_eq!(command["result"], discontinued["data"]);
    assert_eq!(receipt["data"]["recorded_at"], evidence["changed_at"]);
    let history = call(Method::GET, directory.clone(), json!(null))
        .await
        .unwrap();
    assert_eq!(history.status(), StatusCode::OK);
    let history = json_body(history).await;
    let choice = &history["data"][0];
    assert_eq!(choice["id"], json!(assignment));
    assert!(
        choice.get("discontinuation").is_none() && choice.get("discontinuation_reason").is_none()
    );

    let immutable = sqlx::query(
        "UPDATE configured_chart_assignment_changes SET discontinuation_reason=NULL
        WHERE facility_id=$1 AND client_request_id=$2",
    )
    .bind(facility)
    .bind(discontinue_request)
    .execute(&pool)
    .await;
    assert!(immutable.is_err());

    let reasonless_assignment = Uuid::new_v4();
    legacy_assignment(
        &pool,
        facility,
        owner,
        patient,
        None,
        Uuid::new_v4(),
        reasonless_assignment,
        schema,
    )
    .await;
    let reasonless_detail = format!("{directory}/{reasonless_assignment}");
    let reasonless = call(
        Method::PATCH,
        reasonless_detail.clone(),
        json!({"client_request_id":Uuid::new_v4(),"expected_version":1,"status":"discontinued"}),
    )
    .await
    .unwrap();
    assert_eq!(reasonless.status(), StatusCode::OK);
    let reasonless = call(Method::GET, reasonless_detail, json!(null))
        .await
        .unwrap();
    assert_eq!(reasonless.status(), StatusCode::OK);
    let reasonless = json_body(reasonless).await;
    assert_eq!(
        reasonless["data"]["discontinuation"]["changed_by"],
        json!(owner)
    );
    assert!(reasonless["data"]["discontinuation"]
        .get("reason")
        .is_none());

    for (kind, request_id) in [
        ("assignment", assignment),
        ("transition", transition),
        ("observation", observation_id),
    ] {
        let response = call(
            Method::GET,
            format!("{directory}/command-requests/{kind}/{request_id}"),
            json!(null),
        )
        .await
        .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers().get("cache-control").unwrap(), "no-store");
        let bytes = to_bytes(response.into_body(), 128_000).await.unwrap();
        if kind == "observation" {
            // Inspect the precise JSON numeric tokens before a generic Value parser
            // can introduce a second rounding when reading the HTTP response.
            let wire = std::str::from_utf8(&bytes).unwrap();
            assert_eq!(wire.matches("1801.4991239876542").count(), 4);
            assert!(!wire.contains("1801.4991239876545"));
        }
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        let receipt = &body["data"];
        assert!(
            receipt["actor_user_id"] == json!(owner)
                && receipt["patient_id"] == json!(patient)
                && receipt["assignment_id"] == json!(assignment)
                && receipt["client_request_id"] == json!(request_id)
        );
        let command = &receipt["command"];
        assert_eq!(command["kind"], kind);
        match kind {
            "assignment" => {
                assert_eq!(command["result"]["version"], 1);
                assert_eq!(command["result"]["status"], "active");
                assert_eq!(command["reviewed_input"]["template_version"], 1);
            }
            "transition" => {
                assert_eq!(command["reviewed_input"]["expected_version"], 1);
                assert_eq!(command["result"]["status"], "paused");
                assert_eq!(command["result"]["version"], 2);
                assert!(command["reviewed_input"]
                    .get("discontinuation_reason")
                    .is_none());
                assert!(command["result"].get("discontinuation").is_none());
            }
            "observation" => {
                assert_eq!(command["reviewed_input"]["assignment_version"], 1);
                assert_eq!(
                    command["reviewed_input"]["values"]["intake"]["value"].as_f64(),
                    Some(90.0)
                );
                assert!(command["reviewed_input"]["values"].get("balance").is_none());
                assert_eq!(
                    command["result"]["values"]["balance"]["value"].as_f64(),
                    Some(70.0)
                );
                assert_eq!(command["template"]["version"], 1);
            }
            _ => unreachable!(),
        }
    }

    let wrong_patient = call(
        Method::GET,
        format!("/api/v2/patients/{other_patient}/clinical/configured-charts/command-requests/assignment/{assignment}"),
        json!(null),
    ).await.unwrap();
    assert_eq!(wrong_patient.status(), StatusCode::NOT_FOUND);
    let wrong_family = call(
        Method::GET,
        format!("{directory}/command-requests/transition/{observation_id}"),
        json!(null),
    )
    .await
    .unwrap();
    assert_eq!(wrong_family.status(), StatusCode::NOT_FOUND);

    let other_actor = Uuid::from_u128(hms_db::provision::LIMITED_USER_ID);
    for feature in [FeatureKey::Patients, FeatureKey::Encounters] {
        grant_test_feature(&app, other_actor, feature).await;
    }
    for permission in [
        PermissionCode::PatientDemographicsView,
        PermissionCode::ClinicalDocumentationView,
        PermissionCode::ClinicalDocumentationManage,
    ] {
        grant_test_permission(&app, other_actor, permission).await;
    }
    for visibility in [
        PatientDataVisibility::Demographics,
        PatientDataVisibility::FullClinical,
    ] {
        grant_test_patient_visibility(&app, other_actor, visibility).await;
    }
    let viewer = Actor::login(&app, "limited@hms.local").await;
    sqlx::query(
        "DELETE FROM patient_contexts WHERE facility_id=$1 AND user_id=$2 AND patient_id=$3",
    )
    .bind(facility)
    .bind(other_actor)
    .bind(patient)
    .execute(&pool)
    .await
    .unwrap();
    let original_path = format!("{directory}/command-requests/assignment/{assignment}");
    let denied = api_get(app.clone(), &viewer, &original_path).await;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    let denied_detail = api_get(app.clone(), &viewer, &detail).await;
    assert_eq!(denied_detail.status(), StatusCode::FORBIDDEN);
    sqlx::query(
        "INSERT INTO patient_contexts(id,facility_id,user_id,patient_id,context_kind)
         VALUES(gen_random_uuid(),$1,$2,$3,'recent')",
    )
    .bind(facility)
    .bind(other_actor)
    .bind(patient)
    .execute(&pool)
    .await
    .unwrap();
    let foreign = api_get(app.clone(), &viewer, &original_path).await;
    assert_eq!(foreign.status(), StatusCode::NOT_FOUND);
    let foreign = api_get(app.clone(), &viewer, &disposition_receipt).await;
    assert_eq!(foreign.status(), StatusCode::NOT_FOUND);
    let allowed_detail = api_get(app.clone(), &viewer, &detail).await;
    assert_eq!(allowed_detail.status(), StatusCode::OK);
    assert_eq!(
        json_body(allowed_detail).await["data"]["discontinuation"],
        *evidence
    );
}

#[tokio::test]
async fn prescription_mar_generation_creates_interval_doses_and_pharmacy_queue() {
    let app = app().await;
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
        PatientDataVisibility::FullClinical,
    )
    .await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;
    let auth_header = format!("Bearer {access_token}");

    let patient_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("patient list succeeds");
    assert_eq!(patient_response.status(), StatusCode::OK);
    let patient_body = json_body(patient_response).await;
    let patient_id = patient_body["data"][0]["id"]
        .as_str()
        .expect("patient id exists");

    let discharge_encounter_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/encounters")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "encounter_type": "outpatient"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("discharge encounter create succeeds");
    assert_eq!(discharge_encounter_response.status(), StatusCode::OK);
    let discharge_encounter_body = json_body(discharge_encounter_response).await;
    let discharge_encounter_id = discharge_encounter_body["data"]["id"]
        .as_str()
        .expect("discharge encounter id exists");

    let prescription_encounter_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/encounters")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "encounter_type": "outpatient"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("prescription encounter create succeeds");
    assert_eq!(prescription_encounter_response.status(), StatusCode::OK);
    let prescription_encounter_body = json_body(prescription_encounter_response).await;
    let prescription_encounter_id = prescription_encounter_body["data"]["id"]
        .as_str()
        .expect("prescription encounter id exists");

    let ward_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/wards?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("ward list succeeds");
    assert_eq!(ward_response.status(), StatusCode::OK);
    let ward_body = json_body(ward_response).await;
    let ward_id = ward_body["data"][0]["id"].as_str().expect("ward id exists");

    let admission_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/admissions/cases")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "ward_id": ward_id,
                        "encounter_id": discharge_encounter_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("admission case create succeeds");
    assert_eq!(admission_response.status(), StatusCode::OK);
    let admission_body = json_body(admission_response).await;
    let admission_case_id = admission_body["data"]["id"]
        .as_str()
        .expect("admission case id exists");

    let activate_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/admissions/cases/{admission_case_id}/activate"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("admission activation succeeds");
    assert_eq!(activate_response.status(), StatusCode::OK);

    let discharge_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/discharges")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "admission_case_id": admission_case_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("discharge request succeeds");
    assert_eq!(discharge_response.status(), StatusCode::OK);
    let discharge_body = json_body(discharge_response).await;
    let discharge_case_id = discharge_body["data"]["id"]
        .as_str()
        .expect("discharge case id exists");

    let mismatched_discharge_prescription = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/patients/{patient_id}/clinical/prescriptions"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "medication_name": "Discharge mismatch",
                        "dose": "5 mg",
                        "route": "oral",
                        "frequency": "daily",
                        "encounter_id": prescription_encounter_id,
                        "discharge_case_id": discharge_case_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("mismatched discharge prescription request succeeds");
    let mismatched_discharge_status = mismatched_discharge_prescription.status();
    let mismatched_discharge_body = json_body(mismatched_discharge_prescription).await;
    assert_eq!(
        mismatched_discharge_status,
        StatusCode::BAD_REQUEST,
        "{mismatched_discharge_body}"
    );
    assert_eq!(
        mismatched_discharge_body["error"]["details"]["encounter_id"][0],
        "Encounter does not belong to the supplied discharge case."
    );

    let items_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/inventory/items?limit=20")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("inventory item list succeeds");
    assert_eq!(items_response.status(), StatusCode::OK);
    let items_body = json_body(items_response).await;
    let items = items_body["data"].as_array().expect("items array exists");
    let item_id = items
        .iter()
        .find(|item| item["controlled"] == false)
        .and_then(|item| item["id"].as_str())
        .expect("normal inventory item exists");
    let reviewed_unit = items
        .iter()
        .find(|item| item["id"] == item_id)
        .and_then(|item| item["unit"].as_str())
        .expect("selected catalog unit is reviewed");
    let wrong_item_id = items
        .iter()
        .filter_map(|item| item["id"].as_str())
        .find(|candidate| *candidate != item_id)
        .expect("second inventory item exists");

    let prescription_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/patients/{patient_id}/clinical/prescriptions"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "medication_name": "Amoxicillin",
                        "dose": "500 mg",
                        "route": "oral",
                        "frequency": "bid",
                        "inventory_item_id": item_id,
                        "scheduled_stock_policy":{"expected_stock_unit":reviewed_unit,"stock_units_per_dose":1},
                        "start_date": "2026-06-04",
                        "duration_days": 2,
                        "first_dose_at": "2026-06-04T10:00:00Z"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("prescription create succeeds");
    assert_eq!(prescription_response.status(), StatusCode::OK);
    let prescription_body = json_body(prescription_response).await;
    let prescription_id = prescription_body["data"]["id"]
        .as_str()
        .expect("prescription id exists");

    let generate_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/clinical/prescriptions/{prescription_id}/generate-mar"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "admission_case_id": admission_case_id,
                        "days": 2,
                        "first_dose_at": "2026-06-04T10:00:00Z"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("MAR generation succeeds");
    assert_eq!(generate_response.status(), StatusCode::OK);
    let generate_body = json_body(generate_response).await;
    assert_eq!(generate_body["data"]["created_count"], 4);
    assert_eq!(generate_body["data"]["requested_dose_count"], 4);
    assert!(generate_body["data"]["pharmacy_fulfillment_id"].is_string());

    let duplicate_generate = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/clinical/prescriptions/{prescription_id}/generate-mar"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "admission_case_id": admission_case_id,
                        "days": 2,
                        "first_dose_at": "2026-06-04T10:00:00Z"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("duplicate MAR generation succeeds");
    assert_eq!(duplicate_generate.status(), StatusCode::OK);
    let duplicate_body = json_body(duplicate_generate).await;
    assert_eq!(duplicate_body["data"]["created_count"], 0);
    assert_eq!(duplicate_body["data"]["existing_count"], 4);

    let shifted_generate = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/clinical/prescriptions/{prescription_id}/generate-mar"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "admission_case_id": admission_case_id,
                        "days": 2,
                        "first_dose_at": "2026-06-04T11:00:00Z"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("shifted MAR generation returns a response");
    assert_eq!(shifted_generate.status(), StatusCode::CONFLICT);

    let mar_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/nursing/medication-administrations?limit=10&admission_case_id={admission_case_id}"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("MAR list succeeds");
    assert_eq!(mar_response.status(), StatusCode::OK);
    let mar_body = json_body(mar_response).await;
    assert_eq!(mar_body["data"].as_array().expect("MAR list").len(), 4);
    assert_eq!(mar_body["data"][0]["scheduled_at"], "2026-06-04T10:00:00Z");
    assert_eq!(mar_body["data"][1]["scheduled_at"], "2026-06-04T22:00:00Z");
    assert_eq!(mar_body["data"][2]["scheduled_at"], "2026-06-05T10:00:00Z");
    assert_eq!(mar_body["data"][3]["scheduled_at"], "2026-06-05T22:00:00Z");
    assert_eq!(mar_body["data"][0]["frequency"], "bid");
    assert_eq!(mar_body["data"][0]["is_dispensed"], false);

    let queue_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/pharmacy/dispensing-queue?limit=10")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("pharmacy queue succeeds");
    assert_eq!(queue_response.status(), StatusCode::OK);
    let queue_body = json_body(queue_response).await;
    assert_eq!(queue_body["data"].as_array().expect("queue list").len(), 1);
    assert_eq!(queue_body["data"][0]["medication_name"], "Amoxicillin");
    assert_eq!(queue_body["data"][0]["requested_dose_count"], 4);
    assert_eq!(queue_body["data"][0]["next_due_at"], "2026-06-04T10:00:00Z");
    let fulfillment_id = queue_body["data"][0]["id"]
        .as_str()
        .expect("fulfillment id exists");

    let locations_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/inventory/storage-locations?limit=20")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("location list succeeds");
    assert_eq!(locations_response.status(), StatusCode::OK);
    let locations_body = json_body(locations_response).await;
    let location_id = locations_body["data"]
        .as_array()
        .expect("locations array exists")
        .iter()
        .find(|location| location["code"] == "PHARM")
        .and_then(|location| location["id"].as_str())
        .expect("pharmacy location exists");

    let batch_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/inventory/stock-batches")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "item_id": item_id,
                        "location_id": location_id,
                        "expected_unit":reviewed_unit,
                        "batch_number": "MAR-FULFILL-001",
                        "expires_on": "2027-01-31",
                        "quantity_received": 10
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("stock batch create succeeds");
    assert_eq!(batch_response.status(), StatusCode::OK);
    let batch_body = json_body(batch_response).await;
    assert_eq!(batch_body["data"]["quantity_on_hand"], 10);

    let wrong_item_dispense = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/pharmacy/dispensing-queue/{fulfillment_id}/dispense"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "item_id": wrong_item_id,
                        "location_id": location_id,
                        "quantity": 1
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("wrong item dispense returns a response");
    assert_eq!(wrong_item_dispense.status(), StatusCode::BAD_REQUEST);

    let dispense_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/pharmacy/dispensing-queue/{fulfillment_id}/dispense"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "item_id": item_id,
                        "location_id": location_id,
                        "quantity": 4
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("fulfillment dispense succeeds");
    assert_eq!(dispense_response.status(), StatusCode::OK);
    let dispense_body = json_body(dispense_response).await;
    assert_eq!(dispense_body["data"]["dispensed_dose_count"], 4);
    assert_eq!(dispense_body["data"]["remaining_dose_count"], 0);
    assert_eq!(dispense_body["data"]["fulfillment"]["status"], "dispensed");

    let dispensed_mar_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/nursing/medication-administrations?limit=10&admission_case_id={admission_case_id}"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("dispensed MAR list succeeds");
    assert_eq!(dispensed_mar_response.status(), StatusCode::OK);
    let dispensed_mar_body = json_body(dispensed_mar_response).await;
    assert!(dispensed_mar_body["data"]
        .as_array()
        .expect("MAR list")
        .iter()
        .all(|entry| entry["is_dispensed"] == true));

    let regimen_change = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v2/clinical/prescriptions/{prescription_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(json!({"dose": "1000 mg"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(regimen_change.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(regimen_change).await["error"]["code"],
        "prescription_regimen_locked"
    );
    let dose_id = dispensed_mar_body["data"][0]["id"]
        .as_str()
        .expect("dose id exists");
    let next_dose_id = dispensed_mar_body["data"][1]["id"]
        .as_str()
        .expect("next dose id exists");
    let administer_uri = format!("/api/v2/nursing/medication-administrations/{dose_id}/administer");
    let mut first_recorded_outcome = None;
    for _ in 0..2 {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(&administer_uri)
                    .header(AUTHORIZATION, auth_header.clone())
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let recorded = json_body(response).await["data"].clone();
        if let Some(first) = &first_recorded_outcome {
            assert_eq!(
                &recorded, first,
                "same-actor replay preserves every recorded field"
            );
        } else {
            first_recorded_outcome = Some(recorded);
        }
    }
    let hold = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v2/clinical/prescriptions/{prescription_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(json!({"status":"on_hold"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(hold.status(), StatusCode::OK);
    let blocked = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/nursing/medication-administrations/{next_dose_id}/administer"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(blocked.status(), StatusCode::CONFLICT);
    let held_mar = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/nursing/medication-administrations?limit=100")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let held_body = json_body(held_mar).await;
    let held = held_body["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == next_dose_id)
        .expect("held dose remains visible");
    assert_eq!(held["status"], "held");

    for (status, is_active) in [("on_hold", false), ("active", true), ("stopped", false)] {
        if status != "on_hold" {
            let update = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::PATCH)
                        .uri(format!("/api/v2/clinical/prescriptions/{prescription_id}"))
                        .header(AUTHORIZATION, auth_header.clone())
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"status": status}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(update.status(), StatusCode::OK);
        }
        let startup = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!("/api/v2/patients/{patient_id}/chronicle?limit=100"))
                    .header(AUTHORIZATION, auth_header.clone())
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(startup.status(), StatusCode::OK);
        let startup = json_body(startup).await;
        let active = startup["data"]["summaries"]["medications"]
            .as_array()
            .unwrap();
        assert_eq!(
            active.iter().any(|rx| rx["id"] == prescription_id),
            is_active
        );
        assert!(active.iter().all(|rx| rx["status"] == "active"));
        assert!(startup["data"].get("active_medications").is_none());
        assert!(startup["data"]["prescriptions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|rx| rx["id"] == prescription_id && rx["status"] == status));
        assert!(startup["data"]["timeline"]["data"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == prescription_id && entry["data"]["status"] == status));
    }

    let prn_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/patients/{patient_id}/clinical/prescriptions"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "medication_name": "Salbutamol",
                        "dose": "2 puffs",
                        "route": "inhaled",
                        "frequency": "prn"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("PRN prescription create succeeds");
    assert_eq!(prn_response.status(), StatusCode::OK);
    let prn_body = json_body(prn_response).await;
    let prn_prescription_id = prn_body["data"]["id"]
        .as_str()
        .expect("PRN prescription id exists");

    let prn_generate = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/clinical/prescriptions/{prn_prescription_id}/generate-mar"
                ))
                .header(AUTHORIZATION, auth_header)
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "admission_case_id": admission_case_id,
                        "days": 2,
                        "first_dose_at": "2026-06-04T10:00:00Z"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("PRN generation succeeds");
    assert_eq!(prn_generate.status(), StatusCode::OK);
    let prn_generate_body = json_body(prn_generate).await;
    assert_eq!(prn_generate_body["data"]["created_count"], 0);
    assert_eq!(prn_generate_body["data"]["skipped_reason"], "prn");
    assert!(prn_generate_body["data"]["pharmacy_fulfillment_id"].is_null());
}

#[tokio::test]
async fn clinical_documentation_stays_patient_scoped_and_chronicle_ready() {
    let app = app().await;
    grant_test_patient_visibility(
        &app,
        Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
        PatientDataVisibility::FullClinical,
    )
    .await;
    let (access_token, _, _) = login(app.clone(), "owner@hms.local").await;
    let auth_header = format!("Bearer {access_token}");

    let patient_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/patients?limit=20")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("patient list succeeds");
    assert_eq!(patient_response.status(), StatusCode::OK);
    let patient_body = json_body(patient_response).await;
    let patient_id = patient_body["data"][0]["id"]
        .as_str()
        .expect("patient id exists");
    let other_patient_id = patient_body["data"]
        .as_array()
        .expect("patients are returned")
        .iter()
        .filter_map(|patient| patient["id"].as_str())
        .find(|candidate| *candidate != patient_id)
        .expect("second patient id exists");
    let encounter_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/encounters")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "patient_id": patient_id,
                        "encounter_type": "outpatient"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("encounter create succeeds");
    assert_eq!(encounter_response.status(), StatusCode::OK);
    let encounter_body = json_body(encounter_response).await;
    let encounter_id = encounter_body["data"]["id"]
        .as_str()
        .expect("encounter id exists");
    let wrong_patient_note = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/patients/{other_patient_id}/clinical/notes/record"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "client_request_id":Uuid::new_v4(),
                        "note_type": "doctor_note",
                        "title": "Wrong encounter",
                        "body": "Should not attach to another patient's encounter.",
                        "encounter_id": encounter_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("wrong-patient note request completes");
    assert_eq!(wrong_patient_note.status(), StatusCode::CONFLICT);

    let templates = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/clinical/note-templates?limit=1")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("template list succeeds");
    assert_eq!(templates.status(), StatusCode::OK);
    let templates_body = json_body(templates).await;
    assert_eq!(templates_body["page"]["limit"], 1);
    assert!(templates_body["data"][0]["current_revision_id"].is_string());
    assert!(templates_body["data"][0].get("body_template").is_none());
    assert_eq!(templates_body["page"]["has_next"], true);

    let template_create = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/clinical/note-templates/record")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "client_request_id":Uuid::new_v4(),
                        "is_active":true,
                        "title": "Ward Round Note",
                        "note_type": "doctor_note",
                        "body_template": "Subjective\\nObjective\\nAssessment\\nPlan"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("template create succeeds");
    assert_eq!(template_create.status(), StatusCode::OK);
    let template_create_body = json_body(template_create).await;
    let template_id = template_create_body["data"]["template"]["id"]
        .as_str()
        .expect("template id exists");
    assert_eq!(
        template_create_body["data"]["template"]["title"],
        "Ward Round Note"
    );
    assert_eq!(template_create_body["data"]["template"]["is_active"], true);

    let template_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/clinical/note-templates/{template_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("template detail succeeds");
    assert_eq!(template_detail.status(), StatusCode::OK);
    let template_detail_body = json_body(template_detail).await;
    assert_eq!(template_detail_body["data"]["id"], template_id);
    assert_eq!(template_detail_body["data"]["title"], "Ward Round Note");

    let template_update = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/clinical/note-templates/{template_id}/changes"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "client_request_id":Uuid::new_v4(),
                        "expected_version":1,
                        "is_active":true,
                        "note_type":"doctor_note",
                        "change_summary":"Synthetic template correction",
                        "title": "Updated Ward Round Note",
                        "body_template": "Updated SOAP structure"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("template update succeeds");
    assert_eq!(template_update.status(), StatusCode::OK);
    let template_update_body = json_body(template_update).await;
    assert_eq!(
        template_update_body["data"]["template"]["title"],
        "Updated Ward Round Note"
    );
    assert_eq!(
        template_update_body["data"]["template"]["body_template"],
        "Updated SOAP structure"
    );

    let template_delete = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/clinical/note-templates/{template_id}/changes"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type","application/json")
                .body(Body::from(json!({"client_request_id":Uuid::new_v4(),"expected_version":2,"title":"Updated Ward Round Note","note_type":"doctor_note","body_template":"Updated SOAP structure","is_active":false,"change_summary":"Synthetic retirement"}).to_string()))
                .expect("request builds"),
        )
        .await
        .expect("template delete succeeds");
    assert_eq!(template_delete.status(), StatusCode::OK);
    let template_delete_body = json_body(template_delete).await;
    assert_eq!(template_delete_body["data"]["template"]["is_active"], false);

    let templates_after_delete = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v2/clinical/note-templates")
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("template list after delete succeeds");
    assert_eq!(templates_after_delete.status(), StatusCode::OK);
    let templates_after_delete_body = json_body(templates_after_delete).await;
    assert!(!templates_after_delete_body["data"]
        .as_array()
        .expect("template list is an array")
        .iter()
        .any(|template| template["id"] == template_id));

    let note_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/patients/{patient_id}/clinical/notes/record"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "client_request_id":Uuid::new_v4(),
                        "note_type": "nursing_note",
                        "title": "Review note",
                        "body": "History recorded. Assessment and plan captured.",
                        "encounter_id": encounter_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("clinical note create succeeds");
    assert_eq!(note_response.status(), StatusCode::OK);
    let note_body = json_body(note_response).await;
    let note_id = note_body["data"]["note"]["id"]
        .as_str()
        .expect("clinical note id exists");
    assert_eq!(note_body["data"]["note"]["status"], "draft");
    assert_eq!(note_body["data"]["note"]["note_type"], "nursing_note");
    assert_eq!(note_body["data"]["note"]["encounter_id"], encounter_id);

    let note_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/clinical/notes/{note_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("clinical note detail succeeds");
    assert_eq!(note_detail.status(), StatusCode::OK);
    let note_detail_body = json_body(note_detail).await;
    assert_eq!(note_detail_body["data"]["id"], note_id);
    assert_eq!(note_detail_body["data"]["encounter_id"], encounter_id);
    assert_eq!(
        note_detail_body["data"]["body"],
        "History recorded. Assessment and plan captured."
    );

    let notes = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/patients/{patient_id}/clinical/notes?limit=1"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("clinical note list succeeds");
    assert_eq!(notes.status(), StatusCode::OK);
    let notes_body = json_body(notes).await;
    assert_eq!(notes_body["data"].as_array().unwrap().len(), 1);
    assert_eq!(notes_body["page"]["limit"], 1);

    let encounter_notes = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/patients/{patient_id}/clinical/notes?limit=10&encounter_id={encounter_id}"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("encounter-scoped clinical note list succeeds");
    assert_eq!(encounter_notes.status(), StatusCode::OK);
    let encounter_notes_body = json_body(encounter_notes).await;
    assert!(encounter_notes_body["data"]
        .as_array()
        .expect("encounter notes are returned")
        .iter()
        .any(|entry| entry["id"] == note_id && entry["encounter_id"] == encounter_id));

    let timeline = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/patients/{patient_id}/chronicle/timeline?limit=20&encounter_id={encounter_id}"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("chronicle timeline succeeds");
    assert_eq!(timeline.status(), StatusCode::OK);
    let timeline_body = json_body(timeline).await;
    let timeline_entry = timeline_body["data"]
        .as_array()
        .expect("timeline entries are returned")
        .iter()
        .find(|entry| entry["id"] == note_id)
        .expect("created nursing note appears in Chronicle timeline");
    assert_eq!(timeline_entry["type"], "nursing_note");
    assert_eq!(timeline_entry["encounter_id"], encounter_id);
    assert_eq!(timeline_entry["data"]["note_type"], "nursing_note");

    let version_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/clinical/notes/{note_id}/amendments"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({"client_request_id":Uuid::new_v4(),"expected_version":1,"reason":"Synthetic explicit correction", "body": "Updated assessment and plan." }).to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("clinical note version create succeeds");
    assert_eq!(version_response.status(), StatusCode::OK);
    let version_body = json_body(version_response).await;
    assert_eq!(version_body["data"]["note"]["version"], 2);

    let versions = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/clinical/notes/{note_id}/history"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("clinical note version list succeeds");
    assert_eq!(versions.status(), StatusCode::OK);
    let versions_body = json_body(versions).await;
    assert_eq!(versions_body["data"].as_array().unwrap().len(), 2);

    let problem = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/patients/{patient_id}/clinical/problems"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "label": "Hypertension",
                        "onset_date": "2025-01-10"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("problem create succeeds");
    assert_eq!(problem.status(), StatusCode::OK);
    let problem_body = json_body(problem).await;
    assert_eq!(problem_body["data"]["status"], "active");
    let problem_id = problem_body["data"]["id"]
        .as_str()
        .expect("problem id exists");

    let problem_status = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/clinical/problems/{problem_id}/status"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(json!({ "status": "resolved" }).to_string()))
                .expect("request builds"),
        )
        .await
        .expect("problem status update succeeds");
    assert_eq!(problem_status.status(), StatusCode::OK);
    let problem_status_body = json_body(problem_status).await;
    assert_eq!(problem_status_body["data"]["status"], "resolved");

    let problem_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/clinical/problems/{problem_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("problem detail succeeds");
    assert_eq!(problem_detail.status(), StatusCode::OK);
    let problem_detail_body = json_body(problem_detail).await;
    assert_eq!(problem_detail_body["data"]["id"], problem_id);

    let problem_update = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v2/clinical/problems/{problem_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "label": "Essential hypertension",
                        "onset_date": "2026-01-05",
                        "status": "active"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("problem update succeeds");
    assert_eq!(problem_update.status(), StatusCode::OK);
    let problem_update_body = json_body(problem_update).await;
    assert_eq!(
        problem_update_body["data"]["label"],
        "Essential hypertension"
    );
    assert_eq!(problem_update_body["data"]["status"], "active");

    let problem_link = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/clinical/problem-links")
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "problem_id": problem_id,
                        "clinical_note_id": note_id
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("problem link create succeeds");
    assert_eq!(problem_link.status(), StatusCode::OK);
    let problem_link_body = json_body(problem_link).await;
    let problem_link_id = problem_link_body["data"]["id"]
        .as_str()
        .expect("problem link id exists");
    assert_eq!(problem_link_body["data"]["problem_id"], problem_id);
    assert_eq!(problem_link_body["data"]["artifact_kind"], "clinical_note");
    assert_eq!(problem_link_body["data"]["artifact_id"], note_id);

    let problem_links = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/clinical/problem-links?clinical_note_id={note_id}"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("problem link list succeeds");
    assert_eq!(problem_links.status(), StatusCode::OK);
    let problem_links_body = json_body(problem_links).await;
    assert_eq!(problem_links_body["data"][0]["id"], problem_link_id);

    let allergy = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/patients/{patient_id}/clinical/allergies"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "substance": "Penicillin",
                        "reaction": "Rash",
                        "severity": "moderate"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("allergy create succeeds");
    assert_eq!(allergy.status(), StatusCode::OK);
    let allergy_body = json_body(allergy).await;
    let allergy_id = allergy_body["data"]["id"].as_str().expect("allergy id");
    assert_eq!(allergy_body["data"]["status"], "active");

    let allergy_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/clinical/allergies/{allergy_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("allergy detail succeeds");
    assert_eq!(allergy_detail.status(), StatusCode::OK);
    let allergy_detail_body = json_body(allergy_detail).await;
    assert_eq!(allergy_detail_body["data"]["substance"], "Penicillin");

    let prescription = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/patients/{patient_id}/clinical/prescriptions"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "medication_name": "Amlodipine",
                        "dose": "5 mg",
                        "frequency": "daily"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("prescription create succeeds");
    assert_eq!(prescription.status(), StatusCode::OK);
    let prescription_body = json_body(prescription).await;
    let prescription_id = prescription_body["data"]["id"]
        .as_str()
        .expect("prescription id");
    assert_eq!(prescription_body["data"]["status"], "active");

    let prescription_detail = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/clinical/prescriptions/{prescription_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("prescription detail succeeds");
    assert_eq!(prescription_detail.status(), StatusCode::OK);
    let prescription_detail_body = json_body(prescription_detail).await;
    assert_eq!(
        prescription_detail_body["data"]["medication_name"],
        "Amlodipine"
    );

    let pharmacy_context = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/patients/{patient_id}/clinical/pharmacy-context"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("pharmacy clinical context succeeds");
    assert_eq!(pharmacy_context.status(), StatusCode::OK);
    let pharmacy_context_body = json_body(pharmacy_context).await;
    assert!(pharmacy_context_body["data"]
        .get("active_problems")
        .is_none());
    assert!(pharmacy_context_body["data"]["instructions"].is_null());
    assert!(pharmacy_context_body["data"]["prescriber_name"].is_null());
    assert_eq!(
        pharmacy_context_body["data"]["active_allergies"][0]["substance"],
        "Penicillin"
    );
    assert_eq!(
        pharmacy_context_body["data"]["order_relevant_medications"][0]["medication_name"],
        "Amlodipine"
    );

    let chart_entry = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v2/patients/{patient_id}/clinical/chart-entries"
                ))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "entry_type": "blood_pressure",
                        "measured_at": "2026-05-10T14:00:00Z",
                        "value": "130/82",
                        "unit": "mmHg"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("chart entry create succeeds");
    assert_eq!(chart_entry.status(), StatusCode::OK);
    let chart_entry_body = json_body(chart_entry).await;
    assert_eq!(chart_entry_body["data"]["entry_type"], "blood_pressure");

    for path in [
        format!("/api/v2/patients/{patient_id}/clinical/problems?limit=1"),
        format!("/api/v2/patients/{patient_id}/clinical/allergies?limit=1"),
        format!("/api/v2/patients/{patient_id}/clinical/prescriptions?limit=1"),
        format!("/api/v2/patients/{patient_id}/clinical/chart-entries?limit=1"),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(path)
                    .header(AUTHORIZATION, auth_header.clone())
                    .body(Body::empty())
                    .expect("request builds"),
            )
            .await
            .expect("clinical list succeeds");
        assert_eq!(response.status(), StatusCode::OK);
        let body = json_body(response).await;
        assert_eq!(body["data"].as_array().unwrap().len(), 1);
        assert_eq!(body["page"]["limit"], 1);
    }

    let chronicle = |suffix: &str| {
        app.clone().oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/patients/{patient_id}/chronicle{suffix}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("Chronicle request builds"),
        )
    };
    let startup = chronicle("?limit=1").await.expect("startup succeeds");
    let print = chronicle("/print").await.expect("print succeeds");
    assert_eq!(startup.status(), StatusCode::OK);
    assert_eq!(print.status(), StatusCode::OK);
    let startup = json_body(startup).await;
    let print = json_body(print).await;
    let startup = &startup["data"];
    let print = &print["data"];
    for data in [startup, print] {
        assert!(data["patient"]["id"] == patient_id);
        assert!(data["notes"][0]["title"] == "Review note");
        assert!(data["prescriptions"][0]["medication_name"] == "Amlodipine");
    }
    for summary in [&startup["summaries"], print] {
        assert!(summary["problems"][0]["label"] == "Essential hypertension");
        assert!(summary["allergies"][0]["substance"] == "Penicillin");
    }
    assert!(startup["summaries"]["vitals"][0]["value"] == "130/82");
    assert!(print["chart_entries"][0]["value"] == "130/82");

    // The first embedded page must continue on the standalone timeline.
    let timeline = &startup["timeline"];
    assert_eq!(timeline["page"]["has_next"], true);
    let cursor = timeline["page"]["next_cursor"]
        .as_str()
        .expect("next cursor");
    let next = chronicle(&format!("/timeline?limit=1&cursor={cursor}"))
        .await
        .expect("timeline continuation succeeds");
    assert_eq!(next.status(), StatusCode::OK);
    let next = json_body(next).await;
    for page in [timeline, &next] {
        assert_eq!(page["page"]["limit"], 1);
        assert_eq!(page["data"].as_array().unwrap().len(), 1);
        let entry = &page["data"][0];
        assert!(entry["id"].is_string() && entry["type"].is_string());
        assert!(entry["occurred_at"].is_string() && entry["data"].is_object());
        for alias in ["entry_id", "entry_type", "timestamp"] {
            assert!(
                entry.get(alias).is_none(),
                "redundant timeline field {alias}"
            );
        }
    }
    assert!(timeline["data"][0]["id"] != next["data"][0]["id"]);

    let mut vitals = vec![(
        chart_entry_body["data"]["id"].clone(),
        "blood_pressure",
        "blood_pressure",
        "130/82",
        json!("mmHg"),
    )];
    for (entry_type, field, value, unit) in [
        ("weight", "weight", "114.5", json!("lb")),
        ("pulse", "heart_rate", "73", json!(null)),
        ("temperature", "temperature", "100.4", json!("°F")),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!(
                        "/api/v2/patients/{patient_id}/clinical/chart-entries"
                    ))
                    .header(AUTHORIZATION, auth_header.clone())
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "entry_type": entry_type,
                            "measured_at": "2026-05-10T14:05:00Z",
                            "value": value,
                            "unit": unit,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = json_body(response).await;
        vitals.push((body["data"]["id"].clone(), entry_type, field, value, unit));
    }

    for (path, timeline_pointer) in [
        ("chronicle", "/data/timeline/data"),
        ("chronicle/timeline", "/data"),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!(
                        "/api/v2/patients/{patient_id}/{path}?entry_type=vitals&limit=20"
                    ))
                    .header(AUTHORIZATION, auth_header.clone())
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = json_body(response).await;
        let entries = body.pointer(timeline_pointer).unwrap().as_array().unwrap();
        for (id, entry_type, field, value, unit) in &vitals {
            let entry = entries.iter().find(|entry| &entry["id"] == id).unwrap();
            assert!(entry["type"] == "vitals" && entry.get("entry_type").is_none());
            let data = &entry["data"];
            assert_eq!(data["entry_type"], *entry_type);
            assert_eq!(data["value"], *value);
            assert_eq!(data.get("unit"), Some(unit));
            assert_eq!(data[*field], *value);
        }
    }

    let allergy_update = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v2/clinical/allergies/{allergy_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "substance": "Latex",
                        "reaction": "Wheezing",
                        "severity": "severe"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("allergy update succeeds");
    assert_eq!(allergy_update.status(), StatusCode::OK);
    let allergy_update_body = json_body(allergy_update).await;
    assert_eq!(allergy_update_body["data"]["substance"], "Latex");
    assert_eq!(allergy_update_body["data"]["severity"], "severe");

    let allergy_deactivate = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/v2/clinical/allergies/{allergy_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("allergy deactivate succeeds");
    assert_eq!(allergy_deactivate.status(), StatusCode::OK);
    let allergy_deactivate_body = json_body(allergy_deactivate).await;
    assert_eq!(allergy_deactivate_body["data"]["status"], "inactive");

    let prescription_update = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v2/clinical/prescriptions/{prescription_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "dose": "10 mg",
                        "frequency": "twice daily",
                        "status": "stopped"
                    })
                    .to_string(),
                ))
                .expect("request builds"),
        )
        .await
        .expect("prescription update succeeds");
    assert_eq!(prescription_update.status(), StatusCode::OK);
    let prescription_update_body = json_body(prescription_update).await;
    assert_eq!(prescription_update_body["data"]["dose"], "10 mg");
    assert_eq!(prescription_update_body["data"]["frequency"], "twice daily");
    assert_eq!(prescription_update_body["data"]["status"], "stopped");

    let prescription_hold = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v2/clinical/prescriptions/{prescription_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .header("content-type", "application/json")
                .body(Body::from(json!({ "status": "on_hold" }).to_string()))
                .expect("request builds"),
        )
        .await
        .expect("prescription hold succeeds");
    assert_eq!(prescription_hold.status(), StatusCode::CONFLICT);
    let prescription_hold_body = json_body(prescription_hold).await;
    assert_eq!(
        prescription_hold_body["error"]["code"],
        "prescription_course_closed"
    );

    let (limited_token, _, _) = login(app.clone(), "limited@hms.local").await;
    let denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!(
                    "/api/v2/patients/{patient_id}/clinical/notes?limit=1"
                ))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("clinical denial succeeds");
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);

    let denied_summary = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v2/patients/{patient_id}/chronicle"))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("chronicle summary denial succeeds");
    assert_eq!(denied_summary.status(), StatusCode::FORBIDDEN);

    let denied_problem_status = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v2/clinical/problems/{problem_id}/status"))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .header("content-type", "application/json")
                .body(Body::from(json!({ "status": "active" }).to_string()))
                .expect("request builds"),
        )
        .await
        .expect("clinical problem status denial succeeds");
    assert_eq!(denied_problem_status.status(), StatusCode::FORBIDDEN);

    let denied_problem_update = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v2/clinical/problems/{problem_id}"))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .header("content-type", "application/json")
                .body(Body::from(json!({ "label": "Denied" }).to_string()))
                .expect("request builds"),
        )
        .await
        .expect("clinical problem update denial succeeds");
    assert_eq!(denied_problem_update.status(), StatusCode::FORBIDDEN);

    let denied_problem_link = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/v2/clinical/problem-links/{problem_link_id}"))
                .header(AUTHORIZATION, format!("Bearer {limited_token}"))
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("clinical problem link denial succeeds");
    assert_eq!(denied_problem_link.status(), StatusCode::FORBIDDEN);

    let problem_link_delete = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/v2/clinical/problem-links/{problem_link_id}"))
                .header(AUTHORIZATION, auth_header.clone())
                .body(Body::empty())
                .expect("request builds"),
        )
        .await
        .expect("problem link delete succeeds");
    assert_eq!(problem_link_delete.status(), StatusCode::OK);
}
