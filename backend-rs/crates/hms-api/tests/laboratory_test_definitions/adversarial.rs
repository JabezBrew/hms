//! V2 real-router interleavings and controls. AUTHORED, UNCOMPILED, UNRUN.
use super::*;
use chrono::{DateTime, Utc};
use hms_domain::laboratory_test_definitions::*;
use sha2::{Digest, Sha256};
use std::time::Duration;

const CREATE_PATH: &str = "/api/v2/laboratory/test-catalog";
const FENCE_CLASS: i32 = 290035;
const FENCE_SLOT: i32 = 2;

fn create_named(code: &str, key: Uuid) -> Value {
    let mut input = create_input();
    input["code"] = json!(code);
    input["client_request_id"] = json!(key);
    input
}
async fn install_command_fence(pool: &hms_db::PgPool, probe_authority: bool) {
    // This fixture fence starts only after the command acquired its real
    // authority and source locks. Allow the authority test's four independent
    // lock-timeout probes to finish before the synthetic fence can expire.
    sqlx::raw_sql(
        "CREATE FUNCTION lab35_test_command_fence() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF TG_NARGS = 1 THEN PERFORM set_config('lock_timeout','750ms',true); END IF;
            PERFORM pg_advisory_xact_lock(290035,2);
            RETURN NEW;
        END$$;",
    )
    .execute(pool)
    .await
    .unwrap();
    let fixture_trigger = if probe_authority {
        "CREATE TRIGGER lab35_test_command_fence AFTER INSERT ON laboratory_test_definition_commands FOR EACH ROW EXECUTE FUNCTION lab35_test_command_fence('authority_probes')"
    } else {
        "CREATE TRIGGER lab35_test_command_fence AFTER INSERT ON laboratory_test_definition_commands FOR EACH ROW EXECUTE FUNCTION lab35_test_command_fence()"
    };
    sqlx::raw_sql(fixture_trigger).execute(pool).await.unwrap();
}
async fn fence(pool: &hms_db::PgPool) -> sqlx::Transaction<'_, sqlx::Postgres> {
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SELECT pg_advisory_xact_lock($1,$2)")
        .bind(FENCE_CLASS)
        .bind(FENCE_SLOT)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx
}
async fn observed_command_wait(pool: &hms_db::PgPool) -> bool {
    tokio::time::timeout(Duration::from_millis(500), async {
        loop {
            let observed: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND classid=$1::int4::oid AND objid=$2::int4::oid AND objsubid=2 AND NOT granted)")
                .bind(FENCE_CLASS).bind(FENCE_SLOT).fetch_one(pool).await.unwrap();
            if observed { return true; }
            tokio::task::yield_now().await;
        }
    }).await.unwrap_or(false)
}
fn lock_refused(error: &sqlx::Error) -> bool {
    error.as_database_error().and_then(|e| e.code()).as_deref() == Some("55P03")
}
async fn command_count(pool: &hms_db::PgPool, key: Uuid) -> i64 {
    sqlx::query_scalar("SELECT(SELECT count(*) FROM laboratory_catalog_commands WHERE request_key_hash=sha256(uuid_send($1)))+(SELECT count(*) FROM laboratory_test_definition_commands WHERE request_key_hash=sha256(uuid_send($1)))")
        .bind(key).fetch_one(pool).await.unwrap()
}
async fn other_manager(app: &TestApp) -> (Uuid, String) {
    let pool = app.db_pool().await;
    let id = Uuid::new_v4();
    let email = format!("synthetic-lab35-{id}@hms.local");
    sqlx::query("INSERT INTO users(id,facility_id,email,display_name,password_hash,password_change_required) SELECT $1,facility_id,$2,'Synthetic second manager',password_hash,true FROM users WHERE id=$3")
        .bind(id).bind(&email).bind(Uuid::from_u128(hms_db::provision::LIMITED_USER_ID)).execute(&pool).await.unwrap();
    grant_test_permission(app, id, PermissionCode::LaboratoryCatalogManage).await;
    grant_test_feature(app, id, FeatureKey::Laboratory).await;
    let token = public_lifecycle(app, &email, PASSWORD, "SyntheticLab35!SecondCredential").await;
    let (status, _) = request(
        app,
        &token,
        Method::GET,
        "/api/v2/laboratory/test-administration",
        None,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::OK,
        "positive control: second actor has real current ordinary management authority"
    );
    (id, token)
}

#[tokio::test]
async fn native_uncommitted_claim_blocks_http_and_commit_or_rollback_controls_retry() {
    let (app, token) = ordinary(true).await;
    let pool = app.db_pool().await;
    for (committed, raw, canonical) in [
        (false, " native_roll35 ", "NATIVE_ROLL35"),
        (true, " native_commit35 ", "NATIVE_COMMIT35"),
    ] {
        let id = Uuid::new_v4();
        let mut native = pool.begin().await.unwrap();
        sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type,is_active) VALUES($1,$2,$3,'Synthetic native source','serum',false)")
            .bind(id).bind(app.state().facility_id()).bind(raw).execute(&mut *native).await.unwrap();
        let key = Uuid::new_v4();
        let input = create_named(canonical, key);
        let (status, body) =
            request(&app, &token, Method::POST, CREATE_PATH, Some(input.clone())).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body["error"]["code"], "laboratory_catalog_busy");
        assert_eq!(
            command_count(&pool, key).await,
            0,
            "a definite gate refusal leaves no original"
        );
        if committed {
            native.commit().await.unwrap();
        } else {
            native.rollback().await.unwrap();
        }
        let (status, body) = request(&app, &token, Method::POST, CREATE_PATH, Some(input)).await;
        if committed {
            assert_eq!(status, StatusCode::CONFLICT);
            assert_eq!(body["error"]["code"], "laboratory_test_code_conflict");
            let retained: String = sqlx::query_scalar("SELECT code FROM lab_tests WHERE id=$1")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(retained, raw);
            assert_eq!(command_count(&pool, key).await, 0);
        } else {
            assert_eq!(status, StatusCode::OK);
            assert_ne!(body["data"]["revision"]["subject_id"], json!(id));
            assert_eq!(command_count(&pool, key).await, 1);
        }
    }
}

#[tokio::test]
async fn held_http_command_owns_canonical_claim_against_native_raw_alias() {
    let (app, token) = ordinary(true).await;
    let pool = app.db_pool().await;
    install_command_fence(&pool, false).await;
    let held = fence(&pool).await;
    let key = Uuid::new_v4();
    let input = create_named("PUBLIC_FIRST35", key);
    let (published, (observed, refused)) = tokio::join!(
        request(&app, &token, Method::POST, CREATE_PATH, Some(input.clone())),
        async {
            let observed = observed_command_wait(&pool).await;
            let mut tx = pool.begin().await.unwrap();
            sqlx::query("SET LOCAL statement_timeout='150ms'")
                .execute(&mut *tx)
                .await
                .unwrap();
            let attempted=sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type) VALUES($1,$2,' public_first35 ','Synthetic native alias','serum')")
                .bind(Uuid::new_v4()).bind(app.state().facility_id()).execute(&mut *tx).await;
            let refused = attempted.as_ref().err().is_some_and(lock_refused);
            tx.rollback().await.unwrap();
            held.rollback().await.unwrap();
            (observed, refused)
        }
    );
    assert!(observed, "must observe the command at the real SQL fence");
    assert!(
        refused,
        "native insertion must refuse the actual canonical gate, not time out"
    );
    assert_eq!(published.0, StatusCode::OK);
    let retried = request(&app, &token, Method::POST, CREATE_PATH, Some(input)).await;
    assert_eq!(retried, published);
    assert_eq!(command_count(&pool, key).await, 1);
}

#[tokio::test]
async fn concurrent_availability_and_definition_uuid_have_one_original_across_families() {
    let (app, token) = ordinary(true).await;
    let pool = app.db_pool().await;
    let target = create(&app, &token).await;
    let id = target["revision"]["subject_id"].as_str().unwrap();
    let key = Uuid::new_v4();
    let create_input = create_named("CROSS_FAMILY35", key);
    let availability = json!({"client_request_id":key,"expected_version":1,"is_active":false,"reason":"Synthetic concurrent availability"});
    let path = format!("/api/v2/laboratory/test-catalog/{id}/availability");
    let (one, two) = tokio::join!(
        request(
            &app,
            &token,
            Method::POST,
            CREATE_PATH,
            Some(create_input.clone())
        ),
        request(
            &app,
            &token,
            Method::POST,
            &path,
            Some(availability.clone())
        )
    );
    assert_eq!(
        [one.0, two.0]
            .iter()
            .filter(|s| **s == StatusCode::OK)
            .count(),
        1
    );
    assert_eq!(
        [one.0, two.0]
            .iter()
            .filter(|s| **s == StatusCode::CONFLICT)
            .count(),
        1
    );
    assert_eq!(command_count(&pool, key).await, 1);
    let (winner_path, winner_input, original, loser_path, loser_input) = if one.0 == StatusCode::OK
    {
        (
            CREATE_PATH.to_owned(),
            create_input,
            one,
            path,
            availability,
        )
    } else {
        (
            path,
            availability,
            two,
            CREATE_PATH.to_owned(),
            create_input,
        )
    };
    assert_eq!(
        request(&app, &token, Method::POST, &winner_path, Some(winner_input)).await,
        original
    );
    let loser = request(&app, &token, Method::POST, &loser_path, Some(loser_input)).await;
    assert_eq!(loser.0, StatusCode::CONFLICT);
    assert_eq!(
        loser.1["error"]["code"],
        "laboratory_catalog_request_conflict"
    );
}

#[tokio::test]
async fn concurrently_authorized_actors_cannot_adopt_each_others_request_uuid() {
    let (app, first) = ordinary(true).await;
    let (_, second) = other_manager(&app).await;
    let pool = app.db_pool().await;
    let key = Uuid::new_v4();
    let a = create_named("ACTOR_A35", key);
    let b = create_named("ACTOR_B35", key);
    let (one, two) = tokio::join!(
        request(&app, &first, Method::POST, CREATE_PATH, Some(a.clone())),
        request(&app, &second, Method::POST, CREATE_PATH, Some(b.clone()))
    );
    assert_eq!(
        [one.0, two.0]
            .iter()
            .filter(|s| **s == StatusCode::OK)
            .count(),
        1
    );
    assert_eq!(command_count(&pool, key).await, 1);
    let (winner, loser, original, input) = if one.0 == StatusCode::OK {
        (&first, &second, one, a)
    } else {
        (&second, &first, two, b)
    };
    let path = format!("/api/v2/laboratory/test-definition-commands/{key}");
    assert_eq!(
        request(&app, winner, Method::GET, &path, None).await,
        original
    );
    assert_eq!(
        request(&app, loser, Method::GET, &path, None).await.0,
        StatusCode::NOT_FOUND
    );
    let adoption = request(&app, loser, Method::POST, CREATE_PATH, Some(input.clone())).await;
    assert_eq!(adoption.0, StatusCode::CONFLICT);
    assert_eq!(
        adoption.1["error"]["code"],
        "laboratory_catalog_request_conflict"
    );
    assert_eq!(
        request(&app, winner, Method::POST, CREATE_PATH, Some(input)).await,
        original
    );
    let id = original.1["data"]["revision"]["subject_id"]
        .as_str()
        .unwrap();
    let history = request(
        &app,
        loser,
        Method::GET,
        &format!("/api/v2/laboratory/test-catalog/{id}/definition-history"),
        None,
    )
    .await;
    assert_eq!(
        history.0,
        StatusCode::OK,
        "facility metadata history is readable without ownership of the original"
    );
    assert!(history.1["data"][0].get("reviewed_input").is_none());
}

#[tokio::test]
async fn original_http_replay_precedes_later_cas_and_current_history_does_not_acknowledge_it() {
    let (app, token) = ordinary(true).await;
    let (_, other) = other_manager(&app).await;
    let a = create_named("ORIGINAL35", Uuid::new_v4());
    let created = request(&app, &token, Method::POST, CREATE_PATH, Some(a.clone())).await;
    assert_eq!(created.0, StatusCode::OK);
    let id = created.1["data"]["revision"]["subject_id"]
        .as_str()
        .unwrap();
    let key = Uuid::new_v4();
    let correction = json!({"client_request_id":key,"expected_version":"1","changes":{"name":"Synthetic revised name"},"reason":"PRIVATE_REVIEW_SENTINEL35"});
    let path = format!("/api/v2/laboratory/test-catalog/{id}/definition-corrections");
    let saved = request(&app, &token, Method::POST, &path, Some(correction.clone())).await;
    assert_eq!(saved.0, StatusCode::OK);
    let availability=request(&app,&token,Method::POST,&format!("/api/v2/laboratory/test-catalog/{id}/availability"),Some(json!({"client_request_id":Uuid::new_v4(),"expected_version":2,"is_active":true,"reason":"Later availability"}))).await;
    assert_eq!(availability.0, StatusCode::OK);
    assert_eq!(
        request(&app, &token, Method::POST, CREATE_PATH, Some(a)).await,
        created
    );
    assert_eq!(
        request(&app, &token, Method::POST, &path, Some(correction.clone())).await,
        saved
    );
    let current = request(
        &app,
        &token,
        Method::GET,
        &format!("/api/v2/laboratory/test-catalog/{id}/definition"),
        None,
    )
    .await;
    assert_eq!(current.1["data"]["version"], "3");
    assert_ne!(current.1["data"], saved.1["data"]["revision"]["after"]);
    let history = request(
        &app,
        &other,
        Method::GET,
        &format!("/api/v2/laboratory/test-catalog/{id}/definition-history"),
        None,
    )
    .await;
    assert_eq!(history.0, StatusCode::OK);
    assert!(!history.1.to_string().contains("PRIVATE_REVIEW_SENTINEL35"));
    let own_path = format!("/api/v2/laboratory/test-definition-commands/{key}");
    assert_eq!(
        request(&app, &other, Method::GET, &own_path, None).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        request(&app, &token, Method::GET, &own_path, None).await,
        saved
    );
    let mut changed = correction;
    changed["reason"] = json!("Changed intent");
    let refused = request(&app, &token, Method::POST, &path, Some(changed)).await;
    assert_eq!(refused.0, StatusCode::CONFLICT);
    assert_eq!(
        refused.1["error"]["code"],
        "laboratory_catalog_request_conflict"
    );
}

fn native_noop(
    template: &LaboratoryTestDefinitionCommandReceipt,
) -> LaboratoryTestDefinitionCommandReceipt {
    let mut receipt = template.clone();
    receipt.command_id = Uuid::new_v4();
    receipt.client_request_id = Uuid::new_v4();
    receipt.revision.id = Uuid::new_v4();
    receipt.revision.command_id = receipt.command_id;
    if let LaboratoryTestDefinitionReviewedInput::Correct { input, .. } =
        &mut receipt.reviewed_input
    {
        input.client_request_id = receipt.client_request_id;
        input.reason = "PRIVATE_TIED_REASON35".into();
    } else {
        panic!("the native history fixture must be a real no-op correction");
    }
    let digest = Sha256::digest(
        serde_json::to_vec(&serde_json::to_value(&receipt.reviewed_input).unwrap()).unwrap(),
    );
    receipt.input_digest = digest.iter().map(|b| format!("{b:02x}")).collect();
    receipt
}
async fn stage_noop(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    facility: Uuid,
    receipt: &LaboratoryTestDefinitionCommandReceipt,
    audit: bool,
) -> Result<(), sqlx::Error> {
    let r = &receipt.revision;
    sqlx::query("INSERT INTO laboratory_test_definition_revisions(id,command_id,facility_id,subject_id,actor_user_id,action,before_version,after_version,changed,revision,recorded_at) VALUES($1,$2,$3,$4,$5,'correct',$6,$6,false,$7,$8)")
        .bind(r.id).bind(r.command_id).bind(facility).bind(r.subject_id).bind(r.recorded_by_user_id).bind(r.after.version.parse::<i64>().unwrap()).bind(sqlx::types::Json(r)).bind(r.recorded_at).execute(&mut **tx).await?;
    let digest = Sha256::digest(
        serde_json::to_vec(&serde_json::to_value(&receipt.reviewed_input).unwrap()).unwrap(),
    );
    sqlx::query("INSERT INTO laboratory_test_definition_commands(id,facility_id,subject_id,actor_user_id,request_key_hash,payload_digest,revision_id,receipt,recorded_at) VALUES($1,$2,$3,$4,sha256(uuid_send($5)),$6,$7,$8,$9)")
        .bind(r.command_id).bind(facility).bind(r.subject_id).bind(r.recorded_by_user_id).bind(receipt.client_request_id).bind(digest.to_vec()).bind(r.id).bind(sqlx::types::Json(receipt)).bind(r.recorded_at).execute(&mut **tx).await?;
    if audit {
        sqlx::query("INSERT INTO audit_events(id,facility_id,actor_user_id,event_type,resource_type,resource_id,metadata) VALUES($1,$2,$3,'laboratory.catalog.correct_test_definition','laboratory_catalog',$4,$5)")
            .bind(Uuid::new_v4()).bind(facility).bind(r.recorded_by_user_id).bind(r.subject_id).bind(json!({"command_id":r.command_id,"revision_id":r.id,"version":r.after.version,"changed":false})).execute(&mut **tx).await?;
    }
    Ok(())
}
async fn insert_tied_noop_history(
    pool: &hms_db::PgPool,
    facility: Uuid,
    original: &Value,
    count: usize,
) {
    // Native fixture deliberately creates timestamp ties through intrinsic035
    //guards. HTTP production writes still choose their own server times.
    let template: LaboratoryTestDefinitionCommandReceipt =
        serde_json::from_value(original.clone()).unwrap();
    assert!(!template.revision.changed);
    let mut tx = pool.begin().await.unwrap();
    for _ in 0..count {
        stage_noop(&mut tx, facility, &native_noop(&template), true)
            .await
            .unwrap();
    }
    tx.commit().await.unwrap();
}

fn only_history_metadata(value: &Value) -> bool {
    let expected = [
        "id",
        "command_id",
        "action",
        "recorded_at",
        "recorded_by_user_id",
        "before_version",
        "after_version",
        "changed",
    ];
    value.as_object().is_some_and(|row| {
        row.len() == expected.len() && expected.iter().all(|key| row.contains_key(*key))
    })
}
#[tokio::test]
async fn actual_history_cursor_ties_page_caps_and_original_privacy_are_distinct() {
    let (app, token) = ordinary(true).await;
    let (_, other) = other_manager(&app).await;
    let pool = app.db_pool().await;
    let target = create(&app, &token).await;
    let id = target["revision"]["subject_id"].as_str().unwrap();
    let noop=request(&app,&token,Method::POST,&format!("/api/v2/laboratory/test-catalog/{id}/definition-corrections"),Some(json!({"client_request_id":Uuid::new_v4(),"expected_version":"1","changes":{"result_unit":null},"reason":"PRIVATE_HTTP_REASON35"}))).await;
    assert_eq!(noop.0, StatusCode::OK);
    insert_tied_noop_history(&pool, app.state().facility_id(), &noop.1["data"], 103).await;
    let id = Uuid::parse_str(id).unwrap();
    let expected:Vec<Uuid>=sqlx::query_scalar("SELECT id FROM laboratory_test_definition_revisions WHERE facility_id=$1 AND subject_id=$2 ORDER BY recorded_at DESC,id DESC").bind(app.state().facility_id()).bind(id).fetch_all(&pool).await.unwrap();
    assert_eq!(expected.len(), 105);
    let base = format!("/api/v2/laboratory/test-catalog/{id}/definition-history");
    let default = request(&app, &other, Method::GET, &base, None).await;
    assert_eq!(default.0, StatusCode::OK);
    assert_eq!(default.1["data"].as_array().unwrap().len(), 25);
    assert_eq!(default.1["page"]["limit"], 25);
    for query in [
        "limit=0",
        "limit=101",
        "limit=256",
        "cursor=malformed",
        "limit=1&search=forbidden",
    ] {
        assert_eq!(
            request(&app, &other, Method::GET, &format!("{base}?{query}"), None)
                .await
                .0,
            StatusCode::BAD_REQUEST
        );
    }
    let mut uri = format!("{base}?limit=100");
    let mut seen = Vec::new();
    let mut pages = 0;
    loop {
        let (status, body) = request(&app, &other, Method::GET, &uri, None).await;
        assert_eq!(status, StatusCode::OK);
        let rows = body["data"].as_array().unwrap();
        assert!(rows.len() <= 100);
        assert!(rows.iter().all(only_history_metadata));
        assert!(!body.to_string().contains("PRIVATE_"));
        seen.extend(
            rows.iter()
                .map(|r| Uuid::parse_str(r["id"].as_str().unwrap()).unwrap()),
        );
        pages += 1;
        assert!(pages <= 2);
        if !body["page"]["has_next"].as_bool().unwrap() {
            assert!(body["page"]["next_cursor"].is_null());
            break;
        }
        let cursor = body["page"]["next_cursor"].as_str().unwrap();
        uri = format!("{base}?limit=100&cursor={cursor}");
    }
    assert_eq!(
        seen, expected,
        "row-tuple cursor must traverse tied history without repeats or omissions"
    );
    assert_eq!(pages, 2);
    let key = noop.1["data"]["client_request_id"].as_str().unwrap();
    let path = format!("/api/v2/laboratory/test-definition-commands/{key}");
    assert_eq!(
        request(&app, &other, Method::GET, &path, None).await.0,
        StatusCode::NOT_FOUND
    );
    let own = request(&app, &token, Method::GET, &path, None).await;
    assert_eq!(own, noop);
    assert_eq!(
        own.1["data"]["reviewed_input"]["input"]["reason"],
        "PRIVATE_HTTP_REASON35"
    );
    assert_eq!(
        request(
            &app,
            &other,
            Method::GET,
            &format!(
                "/api/v2/laboratory/test-catalog/{}/definition-history",
                Uuid::new_v4()
            ),
            None
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
}

async fn lab_graph_digest(pool: &hms_db::PgPool, facility: Uuid) -> String {
    // Only a synthetic catalogue-graph digest leaves PostgreSQL. Session
    //tokens and clinical records are not selected by this assertion.
    sqlx::query_scalar("SELECT encode(sha256(convert_to(jsonb_build_object('tests',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM lab_tests t WHERE facility_id=$1),'search',(SELECT jsonb_agg(to_jsonb(d) ORDER BY id) FROM search_documents d WHERE facility_id=$1 AND metadata->>'source_table'='lab_tests'),'commands',(SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM laboratory_test_definition_commands c WHERE facility_id=$1),'revisions',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM laboratory_test_definition_revisions r WHERE facility_id=$1),'audit',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM audit_events a WHERE facility_id=$1 AND event_type LIKE 'laboratory.catalog.%'))::text,'UTF8')),'hex')")
        .bind(facility).fetch_one(pool).await.unwrap()
}
async fn write_seen(pool: &hms_db::PgPool) -> bool {
    sqlx::query_scalar("SELECT is_called FROM lab35_test_write_seen")
        .fetch_one(pool)
        .await
        .unwrap()
}
#[tokio::test]
async fn real_http_final_session_denial_rolls_back_after_observed_source_and_evidence_writes() {
    let (app, token) = ordinary(true).await;
    let pool = app.db_pool().await;
    let session = access_claims(&token).session_id;
    sqlx::raw_sql("CREATE SEQUENCE lab35_test_write_seen;CREATE FUNCTION lab35_test_late_revoke() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN PERFORM nextval('lab35_test_write_seen');UPDATE refresh_sessions SET revoked_at=clock_timestamp() WHERE session_id=TG_ARGV[0]::uuid;RETURN NEW;END$$;")
        .execute(&pool).await.unwrap();
    sqlx::query(&format!("CREATE TRIGGER lab35_test_late_revoke AFTER INSERT ON laboratory_test_definition_commands FOR EACH ROW EXECUTE FUNCTION lab35_test_late_revoke('{session}')")).execute(&pool).await.unwrap();
    let before = lab_graph_digest(&pool, app.state().facility_id()).await;
    let key = Uuid::new_v4();
    let input = create_named("LATE_SESSION35", key);
    let denied = request(&app, &token, Method::POST, CREATE_PATH, Some(input.clone())).await;
    assert!(write_seen(&pool).await,"nontransactional marker proves the real source/revision/receipt insert was reached before final denial");
    assert_eq!(denied.0, StatusCode::FORBIDDEN);
    assert_eq!(
        lab_graph_digest(&pool, app.state().facility_id()).await,
        before
    );
    assert_eq!(command_count(&pool, key).await, 0);
    let revoked: bool = sqlx::query_scalar(
        "SELECT revoked_at IS NOT NULL FROM refresh_sessions WHERE session_id=$1",
    )
    .bind(session)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(
        !revoked,
        "the injected session change rolls back with the rejected command"
    );
    sqlx::query(
        "ALTER TABLE laboratory_test_definition_commands DISABLE TRIGGER lab35_test_late_revoke",
    )
    .execute(&pool)
    .await
    .unwrap();
    let accepted = request(&app, &token, Method::POST, CREATE_PATH, Some(input)).await;
    assert_eq!(accepted.0, StatusCode::OK);
    assert_eq!(
        command_count(&pool, key).await,
        1,
        "same exact intent succeeds once the fault is removed"
    );
}

#[tokio::test]
async fn real_http_deadline_expiry_after_observed_writes_rolls_back_and_fresh_retry_succeeds() {
    let (app, token) = ordinary(true).await;
    let pool = app.db_pool().await;
    let session = access_claims(&token).session_id;
    sqlx::raw_sql("CREATE SEQUENCE lab35_test_write_seen;CREATE FUNCTION lab35_test_cross_deadline() RETURNS trigger LANGUAGE plpgsql AS $$DECLARE deadline timestamptz;BEGIN PERFORM nextval('lab35_test_write_seen');SELECT LEAST(expires_at,idle_expires_at,absolute_expires_at) INTO deadline FROM refresh_sessions WHERE session_id=TG_ARGV[0]::uuid;PERFORM pg_sleep(GREATEST(0,extract(epoch FROM(deadline-clock_timestamp())))+0.025);RETURN NEW;END$$;")
        .execute(&pool).await.unwrap();
    sqlx::query(&format!("CREATE TRIGGER lab35_test_cross_deadline AFTER INSERT ON laboratory_test_definition_commands FOR EACH ROW EXECUTE FUNCTION lab35_test_cross_deadline('{session}')")).execute(&pool).await.unwrap();
    // Shorten a real stored session before actual HTTP extraction. No application
    //clock/mock authority is invented, and the marker rejects early-denial passes.
    let deadline:DateTime<Utc>=sqlx::query_scalar("UPDATE refresh_sessions SET idle_expires_at=clock_timestamp()+interval '600 milliseconds' WHERE session_id=$1 RETURNING idle_expires_at").bind(session).fetch_one(&pool).await.unwrap();
    let before = lab_graph_digest(&pool, app.state().facility_id()).await;
    let key = Uuid::new_v4();
    let input = create_named("LATE_DEADLINE35", key);
    let denied = request(&app, &token, Method::POST, CREATE_PATH, Some(input.clone())).await;
    assert!(
        write_seen(&pool).await,
        "must reach the command insert while original proof was still admitted"
    );
    assert_eq!(denied.0, StatusCode::FORBIDDEN);
    let after: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(after >= deadline);
    assert_eq!(
        lab_graph_digest(&pool, app.state().facility_id()).await,
        before
    );
    assert_eq!(command_count(&pool, key).await, 0);
    sqlx::query(
        "ALTER TABLE laboratory_test_definition_commands DISABLE TRIGGER lab35_test_cross_deadline",
    )
    .execute(&pool)
    .await
    .unwrap();
    let (login, _, _) = login_with_password(app.clone(), "limited@hms.local", PASSWORD).await;
    let confirmed = fixture_json_post(
        &app,
        Some(&login),
        "/api/v2/auth/reauthenticate",
        json!({"current_password":PASSWORD}),
    )
    .await;
    assert_eq!(confirmed.status(), StatusCode::OK);
    let confirmed = json_body(confirmed).await;
    let fresh = confirmed["data"]["access_token"].as_str().unwrap();
    assert_eq!(
        request(&app, fresh, Method::POST, CREATE_PATH, Some(input))
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(command_count(&pool, key).await, 1);
}

#[tokio::test]
async fn current_user_profile_session_and_network_proofs_are_retained_until_publication() {
    let (app, token) = ordinary(true).await;
    let pool = app.db_pool().await;
    let claims = access_claims(&token);
    let facility = app.state().facility_id();
    assert!(
        hms_db::network::get_policy(&pool, facility)
            .await
            .unwrap()
            .configured,
        "this fixture needs the real configured loopback policy"
    );
    let writers = [
        (
            "user permissions",
            "UPDATE users SET permission_version=permission_version+1 WHERE id=$1",
            Uuid::from_u128(hms_db::provision::LIMITED_USER_ID),
        ),
        (
            "facility profile",
            "UPDATE facilities SET deployment_profile='clinic' WHERE id=$1",
            facility,
        ),
        (
            "exact session",
            "UPDATE refresh_sessions SET revoked_at=clock_timestamp() WHERE session_id=$1",
            claims.session_id,
        ),
        (
            "network policy",
            "UPDATE facility_network_policies SET version=version+1 WHERE facility_id=$1",
            facility,
        ),
    ];
    install_command_fence(&pool, true).await;
    let held = fence(&pool).await;
    let key = Uuid::new_v4();
    let input = create_named("RETAINED_PROOFS35", key);
    let (published, (observed, refusals)) = tokio::join!(
        request(&app, &token, Method::POST, CREATE_PATH, Some(input)),
        async {
            let observed = observed_command_wait(&pool).await;
            let mut refusals = Vec::new();
            for (name, statement, id) in writers {
                let mut tx = pool.begin().await.unwrap();
                sqlx::query("SET LOCAL lock_timeout='25ms'")
                    .execute(&mut *tx)
                    .await
                    .unwrap();
                let attempt = sqlx::query(statement).bind(id).execute(&mut *tx).await;
                refusals.push((name, attempt.as_ref().err().is_some_and(lock_refused)));
                tx.rollback().await.unwrap();
            }
            held.rollback().await.unwrap();
            (observed, refusals)
        }
    );
    assert!(observed);
    assert_eq!(published.0, StatusCode::OK);
    for (name, refused) in refusals {
        assert!(
            refused,
            "{name} writer did not conflict with retained proof"
        );
    }
    assert_eq!(command_count(&pool, key).await, 1);
    for (name, statement, id) in writers {
        let mut tx = pool.begin().await.unwrap();
        let updated = sqlx::query(statement)
            .bind(id)
            .execute(&mut *tx)
            .await
            .unwrap();
        assert_eq!(
            updated.rows_affected(),
            1,
            "{name} probe targets exactly one writable row"
        );
        tx.rollback().await.unwrap();
    }
    // After publication the ordinary permission writer can complete. The same
    //old credential must then lose access instead of reusing cached authority.
    let removed=sqlx::query("DELETE FROM user_permissions WHERE user_id=$1 AND permission_code='laboratory.catalog.manage'")
        .bind(Uuid::from_u128(hms_db::provision::LIMITED_USER_ID)).execute(&pool).await.unwrap();
    assert_eq!(removed.rows_affected(), 1);
    let denied = request(
        &app,
        &token,
        Method::GET,
        &format!("/api/v2/laboratory/test-definition-commands/{key}"),
        None,
    )
    .await;
    assert!(matches!(
        denied.0,
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
    ));
    assert!(denied.1.get("data").is_none());
}

#[tokio::test]
async fn incomplete_native_original_cannot_commit_but_complete_control_is_recoverable() {
    let (app, token) = ordinary(true).await;
    let pool = app.db_pool().await;
    let target = create(&app, &token).await;
    let id = target["revision"]["subject_id"].as_str().unwrap();
    let noop=request(&app,&token,Method::POST,&format!("/api/v2/laboratory/test-catalog/{id}/definition-corrections"),Some(json!({"client_request_id":Uuid::new_v4(),"expected_version":"1","changes":{"result_unit":null},"reason":"Native completeness control"}))).await;
    assert_eq!(noop.0, StatusCode::OK);
    let template: LaboratoryTestDefinitionCommandReceipt =
        serde_json::from_value(noop.1["data"].clone()).unwrap();
    let receipt = native_noop(&template);
    let before = lab_graph_digest(&pool, app.state().facility_id()).await;
    let mut tx = pool.begin().await.unwrap();
    stage_noop(&mut tx, app.state().facility_id(), &receipt, false)
        .await
        .unwrap();
    let staged: i64 =
        sqlx::query_scalar("SELECT count(*) FROM laboratory_test_definition_commands WHERE id=$1")
            .bind(receipt.command_id)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert_eq!(staged, 1);
    let refused = tx.commit().await.unwrap_err();
    assert_eq!(
        refused.as_database_error().unwrap().message(),
        "laboratory_test_definition_incomplete"
    );
    assert_eq!(
        lab_graph_digest(&pool, app.state().facility_id()).await,
        before
    );
    assert_eq!(command_count(&pool, receipt.client_request_id).await, 0);
    let path = format!(
        "/api/v2/laboratory/test-definition-commands/{}",
        receipt.client_request_id
    );
    assert_eq!(
        request(&app, &token, Method::GET, &path, None).await.0,
        StatusCode::NOT_FOUND
    );
    let mut tx = pool.begin().await.unwrap();
    stage_noop(&mut tx, app.state().facility_id(), &receipt, true)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let recovered = request(&app, &token, Method::GET, &path, None).await;
    assert_eq!(recovered.0, StatusCode::OK);
    assert_eq!(recovered.1["data"], serde_json::to_value(receipt).unwrap());
}
