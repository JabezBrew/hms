use super::*;

#[tokio::test]
async fn active_triage_queue_paginates_by_acuity_and_keeps_arrival_view() {
    let app = app().await;
    let owner = Actor::login(&app, "owner@hms.local").await;
    let pool = app.db_pool().await;
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let mut triage_ids = Vec::new();
    for (index, (name, acuity, status, arrival)) in [
        ("Routine", "routine", "waiting", "2024-01-01T00:00:00Z"),
        (
            "Completed",
            "emergency",
            "completed",
            "2024-01-01T00:01:00Z",
        ),
        (
            "Cancelled",
            "emergency",
            "cancelled",
            "2024-01-01T00:02:00Z",
        ),
        ("Assigned", "urgent", "assigned", "2024-01-02T00:00:00Z"),
        (
            "EmergencyOne",
            "emergency",
            "waiting",
            "2024-01-03T00:00:00Z",
        ),
        (
            "EmergencyTwo",
            "emergency",
            "waiting",
            "2024-01-03T00:00:00Z",
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let patient = assert_json_status(
            api_post_json(
                app.clone(),
                &owner,
                "/api/v2/patients",
                json!({
                    "first_name": "Synthetic",
                    "last_name": name,
                    "date_of_birth": format!("1992-04-{}", index + 12),
                    "sex": "female"
                }),
            )
            .await,
            StatusCode::OK,
        )
        .await;
        let intake = assert_json_status(
            api_post_json(
                app.clone(),
                &owner,
                "/api/v2/care-areas/emergency/intake",
                json!({
                    "patient_id": patient["data"]["id"],
                    "acuity": acuity,
                    "idempotency_key": format!("triage-queue-{name}")
                }),
            )
            .await,
            StatusCode::OK,
        )
        .await;
        let id = intake["data"]["triage"]["id"]
            .as_str()
            .unwrap()
            .parse::<Uuid>()
            .unwrap();
        let arrival = arrival.parse::<chrono::DateTime<Utc>>().unwrap();
        sqlx::query(
            "UPDATE triage_queue SET created_at = $1, status = $2, assigned_to_user_id = $3 WHERE id = $4",
        )
        .bind(arrival)
        .bind(status)
        .bind((status == "assigned").then_some(owner_id))
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
        triage_ids.push(id);
    }
    let [routine, completed, cancelled, assigned, first_emergency, second_emergency] =
        triage_ids.try_into().unwrap();
    let mut ordered_emergencies = [first_emergency, second_emergency];
    ordered_emergencies.sort();

    // A one-row page crosses both a timestamp tie and the acuity boundaries.
    let mut cursor = String::new();
    for (index, expected) in ordered_emergencies
        .into_iter()
        .chain([assigned, routine])
        .enumerate()
    {
        let path = format!("/api/v2/triage?view=active&limit=1{cursor}");
        let page =
            assert_json_status(api_get(app.clone(), &owner, path).await, StatusCode::OK).await;
        assert_eq!(ids(&page), [expected]);
        assert_eq!(page["page"]["has_next"], index < 3);
        if let Some(next_cursor) = page["page"]["next_cursor"].as_str() {
            cursor = format!("&cursor={next_cursor}");
            if index == 0 {
                let mismatched = format!("/api/v2/triage?view=arrival{cursor}");
                assert_eq!(
                    api_get(app.clone(), &owner, mismatched).await.status(),
                    StatusCode::BAD_REQUEST
                );
            }
        }
    }

    // The waiting-only Emergency preview keeps its arrival ordering and cursor.
    let path = "/api/v2/triage?status=waiting&limit=1";
    let arrival_page =
        assert_json_status(api_get(app.clone(), &owner, path).await, StatusCode::OK).await;
    assert_eq!(ids(&arrival_page), [routine]);
    let arrival_cursor = arrival_page["page"]["next_cursor"].as_str().unwrap();
    let arrival_page_two = assert_json_status(
        api_get(
            app.clone(),
            &owner,
            format!("/api/v2/triage?view=arrival&status=waiting&cursor={arrival_cursor}"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(ids(&arrival_page_two), ordered_emergencies);
    assert_eq!(
        api_get(
            app.clone(),
            &owner,
            format!("/api/v2/triage?view=active&cursor={arrival_cursor}")
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST,
    );

    let filtered = assert_json_status(
        api_get(
            app.clone(),
            &owner,
            format!("/api/v2/triage?view=active&status=assigned&acuity=urgent&assigned_to_user_id={owner_id}"),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(ids(&filtered), [assigned]);

    let unfiltered = assert_json_status(
        api_get(app.clone(), &owner, "/api/v2/triage").await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        ids(&unfiltered),
        [
            routine,
            completed,
            cancelled,
            assigned,
            ordered_emergencies[0],
            ordered_emergencies[1]
        ]
    );

    sqlx::query(
        "UPDATE triage_queue q SET patient_id=other.patient_id
         FROM triage_queue other WHERE q.id=$1 AND other.id=$2",
    )
    .bind(routine)
    .bind(cancelled)
    .execute(&pool)
    .await
    .unwrap();
    for view in ["active", "arrival"] {
        let page = assert_json_status(
            api_get(app.clone(), &owner, format!("/api/v2/triage?view={view}")).await,
            StatusCode::OK,
        )
        .await;
        assert!(!ids(&page).contains(&routine));
    }
}

fn ids(page: &Value) -> Vec<Uuid> {
    page["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["id"].as_str().unwrap().parse().unwrap())
        .collect()
}
