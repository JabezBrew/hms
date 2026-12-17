use crate::support::*;
#[path = "../auth_factor_matrix/mod.rs"]
mod matrix;
use crate::support::webauthn_signing::{Ceremony, SoftwareAuthenticator};
use matrix::Matrix;

async fn ok(response: axum::response::Response) -> Value {
    let status = response.status();
    let body = json_body(response).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "safe clinical command error {}",
        body["error"]["code"].as_str().unwrap_or("none")
    );
    body["data"].clone()
}

async fn wait_for_case_requests(
    pool: &hms_db::PgPool,
    count: i64,
    commands: &[&tokio::task::JoinHandle<axum::response::Response>],
) {
    tokio::time::timeout(std::time::Duration::from_secs(3),async {loop {
        let blocked:i64=sqlx::query_scalar("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND state='active' AND cardinality(pg_blocking_pids(pid))>0 AND query ILIKE '%discharge_cases%' AND query NOT ILIKE '%pg_stat_activity%'").fetch_one(pool).await.unwrap();
        if blocked>=count {break;}
        assert!(commands.iter().all(|command| !command.is_finished()),"clinical command reaches the held discharge source");
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }}).await.expect("real clinical requests wait on the discharge parent");
}

#[tokio::test]
async fn retired_commit_never_joins_a_privileged_discharge_override_lock_queue() {
    discharge_lock_queue(false).await;
}

#[cfg(feature = "mfa")]
#[tokio::test]
async fn queued_key_withdrawal_and_discharge_override_remain_independent_of_retired_commit() {
    discharge_lock_queue(true).await;
}

async fn discharge_lock_queue(queue_key_withdrawal: bool) {
    let matrix = Matrix::new().await;
    let app = &matrix.app;
    let pool = app.db_pool().await;
    let owner = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    for permission in [
        PermissionCode::ClinicalDocumentationView,
        PermissionCode::ClinicalDocumentationManage,
        PermissionCode::AdmissionManage,
        PermissionCode::WardBoardViewAll,
    ] {
        grant_test_permission(app, owner, permission).await;
    }
    let (patient, admission): (Uuid, Uuid) =
        sqlx::query_as("SELECT patient_id,admission_case_id FROM discharge_cases WHERE id=$1")
            .bind(matrix.discharge)
            .fetch_one(&pool)
            .await
            .unwrap();
    sqlx::query("INSERT INTO patient_contexts(id,facility_id,user_id,patient_id,context_kind) VALUES(gen_random_uuid(),$1,$2,$3,'inpatient') ON CONFLICT DO NOTHING")
        .bind(app.state().facility_id()).bind(owner).bind(patient).execute(&pool).await.unwrap();
    let (mut token, _, _) = login(app.clone(), "owner@hms.local").await;
    let first_key: Uuid = if queue_key_withdrawal {
        sqlx::query_scalar("SELECT credential_id FROM auth_session_assurance WHERE session_id=$1")
            .bind(access_claims(&token).session_id)
            .fetch_one(&pool)
            .await
            .unwrap()
    } else {
        Uuid::nil()
    };
    if queue_key_withdrawal {
        let added = SoftwareAuthenticator::new();
        let options = ok(fixture_json_post(
            app,
            Some(&token),
            "/api/v2/auth/mfa/webauthn/register/options",
            json!({}),
        )
        .await)
        .await;
        ok(fixture_json_post(app,Some(&token),"/api/v2/auth/mfa/webauthn/register/verify",json!({"mfa_session":options["mfa_session"],"credential":added.registration(&Ceremony::from_options(&options,"http://localhost:8080",0))})).await).await;
        token = step_up_test_session(app, &token, None).await;
    }
    let root = format!("/api/v2/patients/{patient}/chronicle/ward-rounds");
    let round: Uuid = sqlx::query_scalar(
        "INSERT INTO ward_rounds(id,facility_id,patient_id,admission_case_id,status)
         VALUES(gen_random_uuid(),$1,$2,$3,'draft')
         ON CONFLICT (facility_id,admission_case_id) WHERE status='draft'
         DO UPDATE SET status='draft' RETURNING id",
    )
    .bind(app.state().facility_id())
    .bind(patient)
    .bind(admission)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO ward_round_actions(id,facility_id,ward_round_id,patient_id,admission_case_id,action_type,status)
        VALUES(gen_random_uuid(),$1,$2,$3,$4,'discharge_request','draft')")
        .bind(app.state().facility_id()).bind(round).bind(patient).bind(admission).execute(&pool).await.unwrap();
    let mut blocker = pool.begin().await.unwrap();
    sqlx::query("SELECT id FROM discharge_cases WHERE id=$1 FOR UPDATE")
        .bind(matrix.discharge)
        .fetch_one(&mut *blocker)
        .await
        .unwrap();
    // An obsolete tab must never join the ordinary discharge writer's queue.
    let operation = matrix
        .operations
        .iter()
        .find(|operation| operation.name == "discharge blocker override")
        .unwrap()
        .clone();
    let pending_app = app.clone();
    let override_token = token.clone();
    let overriding =
        tokio::spawn(async move { operation.send(&pending_app, &override_token).await });
    wait_for_case_requests(&pool, 1, &[&overriding]).await;
    let pending_app = app.clone();
    let round_token = token.clone();
    let committing = tokio::spawn(async move {
        fixture_json_post(
            &pending_app,
            Some(&round_token),
            &format!("{root}/{round}/commit"),
            json!({"client_request_id":Uuid::new_v4(),"expected_version":1}),
        )
        .await
    });
    let response = tokio::time::timeout(std::time::Duration::from_secs(3), committing)
        .await
        .expect("retirement does not wait for the discharge parent")
        .unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(response).await["error"]["code"],
        "ward_round_retired"
    );
    // Exercise the existing identity lock ordering with an explicit reader.
    // The retired operation itself no longer retains an actor lock.
    let mut proof = pool.begin().await.unwrap();
    sqlx::query("SELECT id FROM users WHERE id=$1 FOR SHARE")
        .bind(owner)
        .fetch_one(&mut *proof)
        .await
        .unwrap();
    let withdrawing = if queue_key_withdrawal {
        let pending_app = app.clone();
        let management_token = token.clone();
        let task = tokio::spawn(async move {
            fixture_json_post(
                &pending_app,
                Some(&management_token),
                &format!("/api/v2/auth/mfa/passkeys/{first_key}/disable"),
                json!({}),
            )
            .await
        });
        tokio::time::timeout(std::time::Duration::from_secs(3),async {loop {
            let blocked:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND state='active' AND cardinality(pg_blocking_pids(pid))>0 AND query ILIKE '%users%' AND query ILIKE '%FOR NO KEY UPDATE%' AND query NOT ILIKE '%pg_stat_activity%')").fetch_one(&pool).await.unwrap();
            if blocked {break;}assert!(!task.is_finished(),"real key withdrawal must queue behind retained actor proof");tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }}).await.expect("key withdrawal reaches the held actor");
        Some(task)
    } else {
        None
    };
    blocker.commit().await.unwrap();
    let overridden = tokio::time::timeout(std::time::Duration::from_secs(4), overriding)
        .await
        .expect("compatible proof does not deadlock the ordinary discharge override");
    ok(overridden.unwrap()).await;
    proof.commit().await.unwrap();
    let evidence:(i64,i64,String)=sqlx::query_as("SELECT (SELECT count(*) FROM discharge_blocker_overrides WHERE discharge_case_id=$1),(SELECT count(*) FROM ward_round_commands WHERE command_type='committed'),(SELECT status FROM discharge_cases WHERE id=$1)").bind(matrix.discharge).fetch_one(&pool).await.unwrap();
    assert_eq!(evidence, (1, 0, "requested".into()));
    if let Some(withdrawing) = withdrawing {
        let result = tokio::time::timeout(std::time::Duration::from_secs(4), withdrawing)
            .await
            .expect("queued key withdrawal finishes after clinical proof releases")
            .unwrap();
        ok(result).await;
        let active:i64=sqlx::query_scalar("SELECT count(*) FROM auth_webauthn_credentials WHERE user_id=$1 AND disabled_at IS NULL").bind(owner).fetch_one(&pool).await.unwrap();
        assert_eq!(active, 1);
    }
}
