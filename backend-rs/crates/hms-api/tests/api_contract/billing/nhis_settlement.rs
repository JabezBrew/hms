use super::*;

const REMITTANCE: &str = "/api/v2/nhis/remittance-imports";

async fn post(app: &TestApp, actor: &Actor, path: &str, payload: Value) -> Value {
    assert_json_status(
        api_post_json(app.clone(), actor, path, payload).await,
        StatusCode::OK,
    )
    .await
}

async fn rejection(
    app: &TestApp,
    actor: &Actor,
    path: &str,
    body: Value,
    status: StatusCode,
    code: &str,
) {
    let response =
        assert_json_status(api_post_json(app.clone(), actor, path, body).await, status).await;
    assert_eq!(response["error"]["code"], code);
}

#[tokio::test]
async fn nhis_settlement_preserves_exact_claim_allocations_and_actor_receipts() {
    let app = app().await;
    enroll_owner_test_passkey(&app).await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let limited = Actor::login(&app, "limited@hms.local").await;
    let prices = assert_json_status(
        api_get(app.clone(), &owner, "/api/v2/billing/service-prices").await,
        StatusCode::OK,
    )
    .await;
    let patients = assert_json_status(
        api_get(app.clone(), &owner, "/api/v2/patients?limit=1").await,
        StatusCode::OK,
    )
    .await;
    let mut claims = Vec::new();
    for quantity in [1, 2] {
        let invoice = post(
            &app,
            &owner,
            "/api/v2/billing/invoices",
            json!({
                "patient_id": patients["data"][0]["id"],
                "service_price_id": prices["data"][0]["id"],
                "quantity": quantity
            }),
        )
        .await;
        let claim = post(
            &app,
            &owner,
            "/api/v2/nhis/claims",
            json!({"invoice_id": invoice["data"]["id"]}),
        )
        .await;
        claims.push(claim["data"]["id"].clone());
    }

    let created = post(
        &app,
        &owner,
        "/api/v2/nhis/batches",
        json!({"claim_ids": claims}),
    )
    .await;
    let batch_id = created["data"]["id"].as_str().unwrap();
    let review_path = format!("/api/v2/nhis/batches/{batch_id}/settlement-review");
    let submit_path = format!("/api/v2/nhis/batches/{batch_id}/record-submission");
    let export = post(
        &app,
        &owner,
        &format!("/api/v2/nhis/batches/{batch_id}/export"),
        json!(null),
    )
    .await;
    let early_path = format!(
        "/api/v2/nhis/claims/{}/ar-adjustments",
        claims[0].as_str().unwrap()
    );
    post(
        &app,
        &owner,
        &early_path,
        json!({"adjustment_kind": "adjustment", "amount_minor": 1, "reason": "Synthetic pre-submission adjustment"}),
    )
    .await;
    let review = assert_json_status(
        api_get(app.clone(), &owner, &review_path).await,
        StatusCode::OK,
    )
    .await;
    let members = review["data"]["claims"].as_array().unwrap();
    assert_eq!(members.len(), 2);
    assert_eq!(review["data"]["status"], "exported");
    let first = members[0]["payer_receivable_minor"].as_i64().unwrap();
    let second = members[1]["payer_receivable_minor"].as_i64().unwrap();
    let currency = review["data"]["currency"].clone();
    let partial = first / 2;
    assert!(partial > 0);
    let paid_date = Utc::now().date_naive();
    let allocation = |index: usize, expected, paid| {
        json!({
            "claim_id": members[index]["claim_id"],
            "expected_payer_receivable_minor": expected,
            "paid_amount_minor": paid,
            "paid_date": paid_date,
        })
    };
    let payment = |id: Uuid, reference: &str, total, allocations| {
        json!({
            "client_request_id": id, "batch_id": batch_id, "reference": reference,
            "currency": currency, "total_paid_minor": total, "allocations": allocations,
        })
    };
    let remittance_id = Uuid::new_v4();
    let part = payment(
        remittance_id,
        "SYNTHETIC-REMIT-01",
        partial + second,
        vec![allocation(0, first, partial), allocation(1, second, second)],
    );
    rejection(
        &app,
        &owner,
        REMITTANCE,
        part.clone(),
        StatusCode::CONFLICT,
        "nhis_remittance_batch_ineligible",
    )
    .await;

    let submit_id = Uuid::new_v4();
    let submit = json!({
        "client_request_id": submit_id,
        "expected_export_checksum": export["data"]["checksum"],
        "submission_reference": "SYNTHETIC-SUBMIT-01",
    });
    let mut wrong_checksum = submit.clone();
    wrong_checksum["expected_export_checksum"] = json!("a".repeat(64));
    rejection(
        &app,
        &owner,
        &submit_path,
        wrong_checksum,
        StatusCode::CONFLICT,
        "nhis_submission_review_changed",
    )
    .await;
    let submitted = post(&app, &owner, &submit_path, submit.clone()).await;
    assert_eq!(submitted["data"]["reviewed_input"], submit);
    assert_eq!(submitted["data"]["result"]["status"], "submitted");
    let governed_path = format!(
        "/api/v2/nhis/claims/{}/ar-adjustments",
        members[0]["claim_id"].as_str().unwrap()
    );
    for kind in ["remittance", "reconciliation", "adjustment", "write_off"] {
        rejection(
            &app,
            &owner,
            &governed_path,
            json!({"adjustment_kind": kind, "amount_minor": first, "reason": "Synthetic standalone attempt"}),
            StatusCode::CONFLICT,
            "nhis_ar_adjustment_batch_controlled",
        )
        .await;
    }
    assert_eq!(
        post(&app, &owner, &submit_path, submit.clone()).await,
        submitted
    );
    let mut changed_submission = submit.clone();
    changed_submission["submission_reference"] = json!("SYNTHETIC-SUBMIT-02");
    rejection(
        &app,
        &owner,
        &submit_path,
        changed_submission,
        StatusCode::CONFLICT,
        "nhis_submission_request_conflict",
    )
    .await;

    let mut wrong_total = part.clone();
    wrong_total["total_paid_minor"] = json!(partial + second + 1);
    rejection(
        &app,
        &owner,
        REMITTANCE,
        wrong_total,
        StatusCode::BAD_REQUEST,
        "nhis_remittance_allocations_invalid",
    )
    .await;
    let mut wrong_member = part.clone();
    wrong_member["allocations"][1]["claim_id"] = json!(Uuid::new_v4());
    rejection(
        &app,
        &owner,
        REMITTANCE,
        wrong_member,
        StatusCode::CONFLICT,
        "nhis_remittance_claim_ineligible",
    )
    .await;

    let posted = post(&app, &owner, REMITTANCE, part.clone()).await;
    assert_eq!(posted["data"]["reviewed_input"], part);
    assert_eq!(
        posted["data"]["result"]["total_paid_minor"],
        partial + second
    );
    assert_eq!(post(&app, &owner, REMITTANCE, part.clone()).await, posted);
    let mut changed = part;
    changed["reference"] = json!("SYNTHETIC-REMIT-02");
    rejection(
        &app,
        &owner,
        REMITTANCE,
        changed,
        StatusCode::CONFLICT,
        "nhis_remittance_request_conflict",
    )
    .await;
    let stale = payment(
        Uuid::new_v4(),
        "SYNTHETIC-REMIT-02",
        partial,
        vec![allocation(0, first, partial)],
    );
    rejection(
        &app,
        &owner,
        REMITTANCE,
        stale,
        StatusCode::CONFLICT,
        "nhis_remittance_review_changed",
    )
    .await;
    let reused = payment(
        Uuid::new_v4(),
        "SYNTHETIC-REMIT-01",
        first - partial,
        vec![allocation(0, first - partial, first - partial)],
    );
    rejection(
        &app,
        &owner,
        REMITTANCE,
        reused,
        StatusCode::CONFLICT,
        "nhis_remittance_reference_used",
    )
    .await;

    let current = assert_json_status(
        api_get(app.clone(), &owner, &review_path).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(current["data"]["status"], "submitted");
    assert_eq!(
        current["data"]["claims"][0]["payer_receivable_minor"],
        first - partial
    );
    assert_eq!(current["data"]["claims"][0]["status"], "submitted");
    assert_eq!(current["data"]["claims"][1]["payer_receivable_minor"], 0);
    assert_eq!(current["data"]["claims"][1]["status"], "remitted");

    let final_payment = payment(
        Uuid::new_v4(),
        "SYNTHETIC-REMIT-02",
        first - partial,
        vec![allocation(0, first - partial, first - partial)],
    );
    post(&app, &owner, REMITTANCE, final_payment).await;
    let closed = assert_json_status(
        api_get(app.clone(), &owner, &review_path).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(closed["data"]["status"], "remitted");
    rejection(
        &app,
        &owner,
        &governed_path,
        json!({"adjustment_kind": "remittance", "amount_minor": 1, "reason": "Synthetic duplicate"}),
        StatusCode::CONFLICT,
        "nhis_ar_adjustment_batch_controlled",
    )
    .await;
    let receipt_path = format!("{REMITTANCE}/{remittance_id}/receipt");
    assert_eq!(
        assert_json_status(
            api_get(app.clone(), &owner, &receipt_path).await,
            StatusCode::OK
        )
        .await,
        posted,
    );
    assert_eq!(
        api_get(app.clone(), &limited, &receipt_path).await.status(),
        StatusCode::FORBIDDEN,
    );
    assert_eq!(
        assert_json_status(
            api_get(
                app.clone(),
                &owner,
                &format!("/api/v2/nhis/submission-receipts/{submit_id}")
            )
            .await,
            StatusCode::OK,
        )
        .await,
        submitted,
    );
    let lines = assert_json_status(
        api_get(
            app.clone(),
            &owner,
            &format!("{REMITTANCE}/{remittance_id}/lines"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let lines = lines["data"].as_array().unwrap();
    assert_eq!(lines.len(), 2);
    assert!(lines.iter().any(|line| line["match_status"] == "underpaid"));
    assert!(lines.iter().any(|line| line["match_status"] == "matched"));

    let pool = app.db_pool().await;
    let local_batch_id: Uuid = batch_id.parse().unwrap();
    let (posting_count, posted_minor, patient_paid_minor, patient_payment_count): (i64, i64, i64, i64) =
        sqlx::query_as(
            "SELECT
                 (SELECT count(*) FROM remittance_import_lines l
                    JOIN remittance_imports r ON l.import_id = r.id AND l.facility_id = r.facility_id
                    JOIN nhis_claim_ar_adjustments a ON l.ar_adjustment_id = a.id AND l.facility_id = a.facility_id
                    WHERE r.batch_id = $1 AND l.claim_id = a.claim_id AND l.paid_amount_minor = a.amount_minor),
                 (SELECT COALESCE(sum(total_paid_minor), 0)::bigint FROM remittance_imports WHERE batch_id = $1),
                 COALESCE(sum(i.paid_amount_minor), 0)::bigint,
                 (SELECT count(*) FROM payments WHERE invoice_id IN (
                     SELECT c.invoice_id FROM nhis_claims c JOIN nhis_batch_claims b ON c.id = b.claim_id WHERE b.batch_id = $1
                 ))
             FROM nhis_batch_claims b JOIN nhis_claims c ON b.claim_id = c.id
                 JOIN invoices i ON c.invoice_id = i.id
             WHERE b.batch_id = $1",
        )
        .bind(local_batch_id)
        .fetch_one(&pool).await.unwrap();
    assert_eq!(
        (
            posting_count,
            posted_minor,
            patient_paid_minor,
            patient_payment_count
        ),
        (3, first + second, 0, 0)
    );
}
