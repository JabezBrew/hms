use super::*;

const CASH_SESSIONS: &str = "/api/v2/billing/cash-sessions";
const PAYMENTS: &str = "/api/v2/billing/payments";

#[tokio::test]
async fn current_cash_sessions_and_payments_are_scoped_to_the_opening_actor() {
    // The invoice lock below deliberately outlives a four-second delegation.
    let app = app_with_expiry_wait().await;
    let pool = app.db_pool().await;
    let facility_id = app.state().facility_id();
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let other_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO users(id, facility_id, email, display_name, password_hash, is_active, password_change_required)
         SELECT $1, facility_id, 'cash-payment-other@hms.local', 'Synthetic cashier', password_hash, TRUE, FALSE
         FROM users WHERE id = $2",
    )
    .bind(other_id)
    .bind(owner_id)
    .execute(&pool)
    .await
    .expect("second cashier exists");
    grant_test_feature(&app, other_id, FeatureKey::Billing).await;
    for user_id in [owner_id, other_id] {
        grant_test_patient_visibility(&app, user_id, PatientDataVisibility::Demographics).await;
    }
    for permission in [
        PermissionCode::BillingManage,
        PermissionCode::BillingView,
        PermissionCode::PatientDemographicsView,
    ] {
        grant_test_permission(&app, other_id, permission).await;
    }
    let owner = Actor::login(&app, "owner@hms.local").await;
    let other = Actor::login(&app, "cash-payment-other@hms.local").await;
    let owner_drawer_id = Uuid::new_v4();
    let other_drawer_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO cash_drawers(id, facility_id, code, name) VALUES
         ($1, $3, 'payment-fixture-owner', 'Synthetic owner drawer'),
         ($2, $3, 'payment-fixture-other', 'Synthetic other drawer')",
    )
    .bind(owner_drawer_id)
    .bind(other_drawer_id)
    .bind(facility_id)
    .execute(&pool)
    .await
    .expect("cash drawers exist");
    let mut sessions = Vec::new();
    for (actor, drawer_id) in [(&owner, owner_drawer_id), (&other, other_drawer_id)] {
        let opened = assert_json_status(
            api_post_json(
                app.clone(),
                actor,
                CASH_SESSIONS,
                json!({"drawer_id": drawer_id, "opening_float_minor": 1000}),
            )
            .await,
            StatusCode::OK,
        )
        .await;
        sessions.push(opened["data"]["id"].as_str().unwrap().to_owned());
    }
    let owner_session = &sessions[0];
    let other_session = &sessions[1];
    let list_path = format!("{CASH_SESSIONS}?status=open&search=payment-fixture");
    let facility_sessions = assert_json_status(
        api_get(app.clone(), &owner, &list_path).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(facility_sessions["data"].as_array().unwrap().len(), 2);
    let mine_path = format!("{list_path}&mine=true&limit=1");
    for (actor, session_id) in [(&owner, owner_session), (&other, other_session)] {
        let mine = assert_json_status(
            api_get(app.clone(), actor, &mine_path).await,
            StatusCode::OK,
        )
        .await;
        assert_eq!(mine["data"].as_array().unwrap().len(), 1);
        assert_eq!(mine["data"][0]["id"], session_id.as_str());
        assert_eq!(mine["page"]["has_next"], false);
    }

    let patient_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM patients WHERE facility_id = $1 ORDER BY created_at, id LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("synthetic patient exists");
    let service_price_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM service_prices WHERE facility_id = $1 AND active AND currency = 'GHS'
         ORDER BY id LIMIT 1",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("active Ghana cedi price exists");
    let invoice = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            "/api/v2/billing/invoices",
            json!({"patient_id": patient_id, "service_price_id": service_price_id, "quantity": 1}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let invoice_id = invoice["data"]["id"].as_str().unwrap();
    let payment = json!({
        "invoice_id": invoice_id,
        "amount_minor": invoice["data"]["gross_amount_minor"],
        "method": "cash",
        "cash_session_id": owner_session,
    });
    let denied = assert_json_status(
        api_post_json(app.clone(), &other, PAYMENTS, payment.clone()).await,
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(denied["error"]["code"], "payment_create_failed");

    let mut payment = payment;
    let command_id = Uuid::new_v4();
    payment["client_request_id"] = json!(command_id);
    let (created, replay) = tokio::join!(
        api_post_json(app.clone(), &owner, PAYMENTS, payment.clone()),
        api_post_json(app.clone(), &owner, PAYMENTS, payment.clone()),
    );
    let recorded = assert_json_status(created, StatusCode::OK).await;
    let replay = assert_json_status(replay, StatusCode::OK).await;
    assert_eq!(recorded["data"], replay["data"]);
    assert_eq!(recorded["data"]["method"], "cash");
    let amount = recorded["data"]["amount_minor"].as_i64().unwrap();
    let evidence = &recorded["data"]["command_receipt"];
    assert_eq!(evidence["actor_user_id"], json!(owner_id));
    assert_eq!(evidence["reviewed_input"], payment);
    assert_eq!(evidence["result"]["id"], recorded["data"]["id"]);
    assert_eq!(
        evidence["result"]["receipt_number"],
        recorded["data"]["receipt_number"]
    );

    let command_path =
        format!("/api/v2/billing/invoices/{invoice_id}/payment-requests/{command_id}");
    let no_other_actor = api_get(app.clone(), &other, &command_path).await;
    assert_eq!(
        no_other_actor.headers().get("cache-control").unwrap(),
        "no-store"
    );
    let missing = assert_json_status(no_other_actor, StatusCode::NOT_FOUND).await;
    assert_eq!(missing["error"]["code"], "payment_command_not_found");

    let another_invoice = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            "/api/v2/billing/invoices",
            json!({"patient_id": patient_id, "service_price_id": service_price_id, "quantity": 4}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let another_invoice_id = another_invoice["data"]["id"].as_str().unwrap();
    let another_command_path =
        format!("/api/v2/billing/invoices/{another_invoice_id}/payment-requests/{command_id}");
    assert_eq!(
        api_get(app.clone(), &owner, &another_command_path)
            .await
            .status(),
        StatusCode::NOT_FOUND,
    );

    for (actor, changed) in [
        (&other, payment.clone()),
        (&owner, json!({"invoice_id": another_invoice_id})),
        (&owner, json!({"amount_minor": amount + 1})),
        (&owner, json!({"method": "bank_transfer"})),
        (&owner, json!({"cash_session_id": null})),
    ] {
        let mut request = payment.clone();
        request
            .as_object_mut()
            .unwrap()
            .extend(changed.as_object().unwrap().clone());
        let conflict = assert_json_status(
            api_post_json(app.clone(), actor, PAYMENTS, request).await,
            StatusCode::CONFLICT,
        )
        .await;
        assert_eq!(conflict["error"]["code"], "payment_command_conflict");
    }

    let session_path = format!("{CASH_SESSIONS}/{owner_session}");
    let closed = assert_json_status(
        api_post_json(
            app.clone(),
            &owner,
            format!("{session_path}/close"),
            json!({"counted_cash_minor": 1000 + amount}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(closed["data"]["expected_cash_minor"], 1000 + amount);
    assert_eq!(closed["data"]["variance_minor"], 0);

    // Recovery is independent of the current drawer and the current invoice balance.
    let confirmed = api_get(app.clone(), &owner, &command_path).await;
    assert_eq!(
        confirmed.headers().get("cache-control").unwrap(),
        "no-store"
    );
    let confirmed = assert_json_status(confirmed, StatusCode::OK).await;
    assert_eq!(&confirmed["data"], evidence);
    let replay = assert_json_status(
        api_post_json(app.clone(), &owner, PAYMENTS, payment.clone()).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(&replay["data"]["command_receipt"], evidence);

    // An infrastructure failure while saving the receipt rolls back the entire
    // command. The same UUID is safe to retry. Equal commands with different
    // UUIDs are independent legitimate tenders.
    let bank_command_id = Uuid::new_v4();
    let mut bank = json!({
        "client_request_id": bank_command_id,
        "invoice_id": another_invoice_id,
        "amount_minor": 1,
        "method": "bank_transfer",
    });
    sqlx::raw_sql(
        "CREATE FUNCTION test_abort_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN RAISE EXCEPTION 'synthetic receipt failure'; END; $$;
         CREATE TRIGGER test_abort_receipt BEFORE INSERT ON receipts
         FOR EACH ROW EXECUTE FUNCTION test_abort_receipt();",
    )
    .execute(&pool)
    .await
    .unwrap();
    let unconfirmed = assert_json_status(
        api_post_json(app.clone(), &owner, PAYMENTS, bank.clone()).await,
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(unconfirmed["error"]["code"], "payment_create_unconfirmed");
    let bank_path =
        format!("/api/v2/billing/invoices/{another_invoice_id}/payment-requests/{bank_command_id}");
    assert_eq!(
        api_get(app.clone(), &owner, &bank_path).await.status(),
        StatusCode::NOT_FOUND
    );
    sqlx::query("DROP TRIGGER test_abort_receipt ON receipts")
        .execute(&pool)
        .await
        .unwrap();
    let first_bank = assert_json_status(
        api_post_json(app.clone(), &owner, PAYMENTS, bank.clone()).await,
        StatusCode::OK,
    )
    .await;
    bank["client_request_id"] = json!(Uuid::new_v4());
    let second_bank = assert_json_status(
        api_post_json(app.clone(), &owner, PAYMENTS, bank).await,
        StatusCode::OK,
    )
    .await;
    assert_ne!(first_bank["data"]["id"], second_bank["data"]["id"]);

    let other_command_id = Uuid::new_v4();
    let mut other_payment = json!({
        "client_request_id": other_command_id,
        "invoice_id": another_invoice_id,
        "amount_minor": 1,
        "method": "bank_transfer",
    });
    let posted_by_other = assert_json_status(
        api_post_json(app.clone(), &other, PAYMENTS, other_payment.clone()).await,
        StatusCode::OK,
    )
    .await;
    let other_recovery_path = format!(
        "/api/v2/billing/invoices/{another_invoice_id}/payment-requests/{other_command_id}"
    );
    other_payment["client_request_id"] = json!(Uuid::new_v4());
    let mut held_invoice = pool.begin().await.unwrap();
    sqlx::query("SELECT id FROM invoices WHERE facility_id=$1 AND id=$2 FOR UPDATE")
        .bind(facility_id)
        .bind(Uuid::parse_str(another_invoice_id).unwrap())
        .fetch_one(&mut *held_invoice)
        .await
        .unwrap();
    sqlx::query(
        "DELETE FROM user_permissions WHERE user_id=$1 AND permission_code='billing.manage'",
    )
    .bind(other_id)
    .execute(&pool)
    .await
    .unwrap();
    let expires_at: chrono::DateTime<Utc> = sqlx::query_scalar(
        "WITH point AS MATERIALIZED (SELECT clock_timestamp() AS at)
         INSERT INTO delegations (id, facility_id, delegator_user_id, delegate_user_id,
             permission_code, starts_at, ends_at, status, reason)
         SELECT gen_random_uuid(), $1, $2, $3, 'billing.manage', at-interval '1 minute',
             at+interval '4 seconds', 'active', 'Synthetic cashier grant' FROM point
         RETURNING ends_at",
    )
    .bind(facility_id)
    .bind(owner_id)
    .bind(other_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let (post_app, post_other) = (app.clone(), other.clone());
    let post =
        tokio::spawn(
            async move { api_post_json(post_app, &post_other, PAYMENTS, other_payment).await },
        );
    let (get_app, get_other) = (app.clone(), other.clone());
    let get = tokio::spawn(async move { api_get(get_app, &get_other, other_recovery_path).await });
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        loop {
            let waiting: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()
                 AND wait_event_type='Lock' AND query ILIKE '%FROM invoices i JOIN patients p%'",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
            if waiting == 2 {
                break;
            }
            assert!(
                !post.is_finished() && !get.is_finished(),
                "both scoped requests reach the held invoice"
            );
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("both operations retained the live scoped grant before the invoice wait");
    let remaining: i64 = sqlx::query_scalar(
        "SELECT CEIL(EXTRACT(EPOCH FROM ($1::timestamptz-clock_timestamp()))*1000)::bigint",
    )
    .bind(expires_at)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(remaining > 0);
    tokio::time::sleep(std::time::Duration::from_millis(remaining as u64 + 25)).await;
    held_invoice.rollback().await.unwrap();
    for response in [post.await.unwrap(), get.await.unwrap()] {
        let denied = assert_json_status(response, StatusCode::FORBIDDEN).await;
        assert_eq!(denied["error"]["code"], "payment_authorization_expired");
        assert!(denied.get("data").is_none());
    }
    let paid_minor: i64 = sqlx::query_scalar("SELECT paid_amount_minor FROM invoices WHERE id=$1")
        .bind(Uuid::parse_str(another_invoice_id).unwrap())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(paid_minor, 3);
    assert_eq!(
        posted_by_other["data"]["command_receipt"]["actor_user_id"],
        json!(other_id)
    );

    sqlx::query("UPDATE invoices SET status='void' WHERE id=$1")
        .bind(Uuid::parse_str(another_invoice_id).unwrap())
        .execute(&pool)
        .await
        .unwrap();
    let mut bank = first_bank["data"]["command_receipt"]["reviewed_input"].clone();
    let void_replay = assert_json_status(
        api_post_json(app.clone(), &owner, PAYMENTS, bank.clone()).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        void_replay["data"]["command_receipt"],
        first_bank["data"]["command_receipt"]
    );
    bank["client_request_id"] = json!(Uuid::new_v4());
    let void_rejected = assert_json_status(
        api_post_json(app.clone(), &owner, PAYMENTS, bank).await,
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(void_rejected["error"]["code"], "payment_invoice_void");

    payment["client_request_id"] = json!(Uuid::new_v4());
    let stale = assert_json_status(
        api_post_json(app.clone(), &owner, PAYMENTS, payment).await,
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(stale["error"]["code"], "payment_drawer_unavailable");
    let persisted_payment_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM payments WHERE facility_id=$1 AND invoice_id=$2::uuid",
    )
    .bind(facility_id)
    .bind(Uuid::parse_str(invoice_id).unwrap())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(persisted_payment_count, 1);
    let after_close =
        assert_json_status(api_get(app, &owner, mine_path).await, StatusCode::OK).await;
    assert!(after_close["data"].as_array().unwrap().is_empty());
}
