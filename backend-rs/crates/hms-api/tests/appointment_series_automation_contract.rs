mod support;

use chrono::DateTime;
use hms_db::appointment_series::run_appointment_scheduler_tick;
use hms_domain::appointment_series::{
    AppointmentSeriesSchedule, AppointmentSeriesScheduledOccurrence,
    CreateAppointmentSeriesScheduleRequest,
};
use support::*;

const AUTOMATION: &str = "/api/v2/scheduling/appointment-series/automation";
const SCHEDULES: &str = "/api/v2/scheduling/appointment-series/schedules";

struct SchedulingFixture {
    app: TestApp,
    worker: Uuid,
    reviewer: Uuid,
    token: String,
    cookie: String,
    csrf: String,
    patient_id: Uuid,
    clinic_id: Uuid,
    service_id: Uuid,
    occurrences: Vec<AppointmentSeriesScheduledOccurrence>,
}

impl SchedulingFixture {
    async fn new() -> Self {
        let app = app().await;
        enroll_owner_test_passkey(&app).await;
        let (token, cookie, csrf) = login(app.clone(), "owner@hms.local").await;
        let reviewer = access_claims(&token).sub;
        let facility = app.state().facility_id();
        let pool = app.db_pool().await;
        let patient_id = sqlx::query_scalar(
            "SELECT id FROM patients
             WHERE facility_id=$1 AND record_status='registered' AND vital_status<>'deceased'
             ORDER BY id LIMIT 1",
        )
        .bind(facility)
        .fetch_one(&pool)
        .await
        .unwrap();
        let clinic_id: Uuid = sqlx::query_scalar(
            "SELECT id FROM clinics WHERE facility_id=$1 AND is_active ORDER BY id LIMIT 1",
        )
        .bind(facility)
        .fetch_one(&pool)
        .await
        .unwrap();
        let service_id = sqlx::query_scalar(
            "INSERT INTO appointment_types(id,facility_id,code,name,default_duration_minutes)
             VALUES(gen_random_uuid(),$1,'SYNTH-AUTO-SERIES','Synthetic automated series',20)
             RETURNING id",
        )
        .bind(facility)
        .fetch_one(&pool)
        .await
        .unwrap();
        let mut occurrences = Vec::new();
        let start = Utc::now()
            .date_naive()
            .and_hms_opt(9, 0, 0)
            .unwrap()
            .and_utc();
        for day in [2, 3] {
            let starts_at = start + Duration::days(day);
            let ends_at = starts_at + Duration::minutes(20);
            let session_id: Uuid = sqlx::query_scalar(
                "INSERT INTO clinic_sessions
                    (id,facility_id,clinic_id,practitioner_user_id,owner_type,owner_id,name,mode,
                     starts_at,ends_at,slot_minutes,capacity)
                 VALUES(gen_random_uuid(),$1,$2,$3,'practitioner',$3,'Synthetic exact slot',
                        'fixed_slot',$4,$5,20,1)
                 RETURNING id",
            )
            .bind(facility)
            .bind(clinic_id)
            .bind(reviewer)
            .bind(starts_at)
            .bind(ends_at)
            .fetch_one(&pool)
            .await
            .unwrap();
            occurrences.push(AppointmentSeriesScheduledOccurrence {
                session_id,
                practitioner_user_id: Some(reviewer),
                starts_at,
                ends_at,
            });
        }
        Self {
            app,
            worker: Uuid::new_v4(),
            reviewer,
            token,
            cookie,
            csrf,
            patient_id,
            clinic_id,
            service_id,
            occurrences,
        }
    }

    async fn send(&self, method: Method, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        let response = self
            .app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(path)
                    .header(AUTHORIZATION, format!("Bearer {}", self.token))
                    .header("content-type", "application/json")
                    .body(body.map_or_else(Body::empty, |value| Body::from(value.to_string())))
                    .unwrap(),
            )
            .await
            .unwrap();
        (response.status(), json_body(response).await)
    }

    async fn change_automation(&self, expected_version: i64, enabled: bool) -> (StatusCode, Value) {
        self.send(
            Method::PUT,
            AUTOMATION,
            Some(json!({
                "expected_version": expected_version,
                "enabled": enabled,
                "service_identity_id": self.worker,
            })),
        )
        .await
    }

    async fn set_automation(&self, expected_version: i64, enabled: bool) {
        let (status, body) = self.change_automation(expected_version, enabled).await;
        assert_eq!(status, StatusCode::OK, "{}", body["error"]["code"]);
        assert_eq!(body["data"]["version"], expected_version + 1);
        assert_eq!(body["data"]["enabled"], enabled);
    }

    async fn plan(&self, valid_for: Duration) -> CreateAppointmentSeriesScheduleRequest {
        let pool = self.app.db_pool().await;
        let now: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
            .fetch_one(&pool)
            .await
            .unwrap();
        let execute_at = now + Duration::seconds(5);
        CreateAppointmentSeriesScheduleRequest {
            client_request_id: Uuid::new_v4(),
            patient_id: self.patient_id,
            clinic_id: self.clinic_id,
            service_id: self.service_id,
            execute_at,
            expires_at: execute_at + valid_for,
            occurrences: self.occurrences.clone(),
        }
    }

    async fn submit(&self, valid_for: Duration) -> (StatusCode, Value) {
        let plan = self.plan(valid_for).await;
        self.send(Method::POST, SCHEDULES, Some(json!(plan))).await
    }

    async fn stage(&self) -> AppointmentSeriesSchedule {
        self.stage_with_validity(Duration::minutes(5)).await
    }

    async fn stage_with_validity(&self, valid_for: Duration) -> AppointmentSeriesSchedule {
        let (status, body) = self.submit(valid_for).await;
        assert_eq!(status, StatusCode::OK, "{}", body["error"]["code"]);
        let staged: AppointmentSeriesSchedule =
            serde_json::from_value(body["data"].clone()).unwrap();
        assert_eq!(staged.state, "staged");
        assert!(staged.booking_series_id.is_none());
        assert!(staged.blocking_reason.is_none());
        staged
    }

    async fn await_due(&self, schedule: &AppointmentSeriesSchedule) {
        self.await_database_time(schedule.execute_at).await;
    }

    async fn await_database_time(&self, time: DateTime<Utc>) {
        let seconds: f64 = sqlx::query_scalar(
            "SELECT GREATEST(0, extract(epoch FROM ($1::timestamptz-clock_timestamp())))::float8",
        )
        .bind(time)
        .fetch_one(&self.app.db_pool().await)
        .await
        .unwrap();
        tokio::time::sleep(std::time::Duration::from_secs_f64(seconds + 0.025)).await;
    }

    async fn state(&self, id: Uuid) -> (String, Option<String>, Option<Uuid>) {
        sqlx::query_as(
            "SELECT state,failure_code,booking_series_id
             FROM appointment_series_schedules WHERE facility_id=$1 AND id=$2",
        )
        .bind(self.app.state().facility_id())
        .bind(id)
        .fetch_one(&self.app.db_pool().await)
        .await
        .unwrap()
    }

    async fn booking_counts(&self) -> (i64, i64) {
        sqlx::query_as(
            "SELECT (SELECT count(*) FROM appointment_series WHERE facility_id=$1 AND service_id=$2),
                    (SELECT count(*) FROM appointments WHERE facility_id=$1 AND appointment_type_id=$2)",
        )
        .bind(self.app.state().facility_id())
        .bind(self.service_id)
        .fetch_one(&self.app.db_pool().await)
        .await
        .unwrap()
    }

    async fn tick(&self, worker: Uuid) -> usize {
        run_appointment_scheduler_tick(&self.app.db_pool().await, worker, 10)
            .await
            .unwrap()
    }
}

async fn exact_receipt(
    app: &TestApp,
    token: &str,
    patient_id: Uuid,
    request_id: Uuid,
) -> (StatusCode, Value) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "{SCHEDULES}/requests/{request_id}?patient_id={patient_id}"
                ))
                .header(AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.headers()["cache-control"], "no-store");
    (response.status(), json_body(response).await)
}

#[tokio::test]
async fn schedule_receipt_confirms_only_the_current_reviewers_exact_patient_and_request() {
    let fixture = SchedulingFixture::new().await;
    fixture.set_automation(0, true).await;
    let plan = fixture.plan(Duration::minutes(5)).await;
    let request_id = plan.client_request_id;
    let patient_id = plan.patient_id;
    let (status, created) = fixture
        .send(Method::POST, SCHEDULES, Some(json!(plan)))
        .await;
    assert_eq!(status, StatusCode::OK, "{}", created["error"]["code"]);
    let (status, recovered) =
        exact_receipt(&fixture.app, &fixture.token, patient_id, request_id).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(recovered["data"]["client_request_id"], json!(request_id));
    assert_eq!(
        recovered["data"]["facility_id"],
        json!(fixture.app.state().facility_id())
    );
    assert_eq!(
        recovered["data"]["recorded_by_user_id"],
        json!(fixture.reviewer)
    );
    assert_eq!(recovered["data"]["schedule"], created["data"]);

    let other_patient: Uuid = sqlx::query_scalar(
        "INSERT INTO patients(id,facility_id,patient_code,first_name,last_name,date_of_birth,sex,status)
         VALUES(gen_random_uuid(),$1,'SYN-SCHEDULE-OTHER','Synthetic','Other',DATE '2000-01-01','other','active')
         RETURNING id",
    )
    .bind(fixture.app.state().facility_id())
    .fetch_one(&fixture.app.db_pool().await)
    .await
    .unwrap();
    let other_actor = login(fixture.app.clone(), "limited@hms.local").await.0;
    let other_user = access_claims(&other_actor).sub;
    let (status, denied) = exact_receipt(&fixture.app, &other_actor, patient_id, request_id).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(denied.get("data").is_none());
    grant_test_permission(&fixture.app, other_user, PermissionCode::AppointmentManage).await;
    grant_test_permission(
        &fixture.app,
        other_user,
        PermissionCode::PatientDemographicsView,
    )
    .await;
    grant_test_patient_visibility(
        &fixture.app,
        other_user,
        PatientDataVisibility::Demographics,
    )
    .await;
    grant_test_feature(&fixture.app, other_user, FeatureKey::Appointments).await;
    let other_actor = login(fixture.app.clone(), "limited@hms.local").await.0;

    for (token, selected_patient, request) in [
        (&other_actor, patient_id, request_id),
        (&fixture.token, other_patient, request_id),
        (&fixture.token, Uuid::new_v4(), request_id),
        (&fixture.token, patient_id, Uuid::new_v4()),
    ] {
        let (status, missing) = exact_receipt(&fixture.app, token, selected_patient, request).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing["error"]["code"],
            "appointment_series_schedule_not_found"
        );
        assert!(missing.get("data").is_none());
    }

    let schedule = created["data"]["id"].as_str().unwrap();
    assert_eq!(
        fixture
            .send(
                Method::POST,
                &format!("{SCHEDULES}/{schedule}/revoke"),
                None
            )
            .await
            .0,
        StatusCode::OK
    );
    let (status, after) = exact_receipt(&fixture.app, &fixture.token, patient_id, request_id).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(after["data"]["schedule"]["id"], schedule);
    assert_eq!(after["data"]["schedule"]["state"], "cancelled");
    assert_eq!(
        after["data"]["schedule"]["occurrences"],
        created["data"]["occurrences"]
    );
    assert_eq!(fixture.booking_counts().await, (0, 0));
}

#[tokio::test]
async fn absent_facility_opt_in_cannot_stage_or_publish_an_exact_plan() {
    let fixture = SchedulingFixture::new().await;
    let (status, body) = fixture.send(Method::GET, AUTOMATION, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["data"]["enabled"], false);
    assert_eq!(body["data"]["version"], 0);
    assert!(body["data"]["service_identity_id"].is_null());

    let (status, body) = fixture.submit(Duration::minutes(5)).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        body["error"]["code"],
        "appointment_series_automation_disabled"
    );
    assert_eq!(fixture.tick(fixture.worker).await, 0);
    let plan_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM appointment_series_schedules WHERE facility_id=$1 AND service_id=$2",
    )
    .bind(fixture.app.state().facility_id())
    .bind(fixture.service_id)
    .fetch_one(&fixture.app.db_pool().await)
    .await
    .unwrap();
    assert_eq!(plan_count, 0);
    assert_eq!(fixture.booking_counts().await, (0, 0));
}

#[tokio::test]
async fn an_active_authority_manager_session_requires_fresh_credential_proof_to_enable_automation()
{
    let mut fixture = SchedulingFixture::new().await;
    let claims = access_claims(&fixture.token);
    let removed = sqlx::query(if hms_domain::auth::MFA_ENABLED {
        "DELETE FROM auth_session_assurance WHERE session_id=$1"
    } else {
        "UPDATE refresh_sessions SET password_verified_at=clock_timestamp()-interval '16 minutes' WHERE session_id=$1"
    })
        .bind(claims.session_id)
        .execute(&fixture.app.db_pool().await)
        .await
        .unwrap();
    assert_eq!(removed.rows_affected(), 1);
    fixture.app.state().invalidate_auth_cache_for_session(
        claims.facility_id,
        claims.sub,
        claims.session_id,
    );

    let (status, current) = fixture.send(Method::GET, "/api/v2/auth/me", None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(current["data"]["permissions"]
        .as_array()
        .unwrap()
        .contains(&json!("admin.authority.manage")));
    let (status, denied) = fixture.change_automation(0, true).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(
        denied["error"]["code"],
        if hms_domain::auth::MFA_ENABLED {
            "passkey_verification_required"
        } else {
            "reauth_required"
        }
    );
    let (status, settings) = fixture.send(Method::GET, AUTOMATION, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(settings["data"]["version"], 0);
    assert_eq!(settings["data"]["enabled"], false);

    fixture.token = step_up_test_session(&fixture.app, &fixture.token, None).await;
    assert_eq!(access_claims(&fixture.token).session_id, claims.session_id);
    fixture.set_automation(0, true).await;
}

#[tokio::test]
async fn matching_worker_publishes_exact_slots_once_after_real_reviewer_logout() {
    let fixture = SchedulingFixture::new().await;
    fixture.set_automation(0, true).await;
    let schedule = fixture.stage().await;
    let logout = fixture
        .app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v2/auth/logout")
                .header(COOKIE, fixture.cookie.as_str())
                .header("x-hms-csrf", fixture.csrf.as_str())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(logout.status(), StatusCode::OK);
    assert_eq!(
        fixture.send(Method::GET, "/api/v2/auth/me", None).await.0,
        StatusCode::UNAUTHORIZED
    );

    fixture.await_due(&schedule).await;
    assert_eq!(fixture.tick(Uuid::new_v4()).await, 0);
    assert_eq!(
        fixture.state(schedule.id).await,
        ("staged".into(), None, None)
    );
    assert_eq!(fixture.booking_counts().await, (0, 0));

    let (first, second) = tokio::join!(fixture.tick(fixture.worker), fixture.tick(fixture.worker));
    assert_eq!(first + second, 1);
    assert_eq!(fixture.tick(fixture.worker).await, 0);
    let (state, failure, series_id) = fixture.state(schedule.id).await;
    assert_eq!(state, "booked");
    assert!(failure.is_none());
    assert_eq!(fixture.booking_counts().await, (1, 2));
    let series_id = series_id.unwrap();
    let pool = fixture.app.db_pool().await;
    let booked = sqlx::query_as::<_, (Uuid, Option<Uuid>, DateTime<Utc>, DateTime<Utc>)>(
        "SELECT clinic_session_id,practitioner_user_id,starts_at,ends_at FROM appointments
         WHERE facility_id=$1 AND series_id=$2 AND patient_id=$3 AND clinic_id=$4
           AND appointment_type_id=$5 AND status='scheduled' AND overbook_reason IS NULL
         ORDER BY starts_at",
    )
    .bind(fixture.app.state().facility_id())
    .bind(series_id)
    .bind(fixture.patient_id)
    .bind(fixture.clinic_id)
    .bind(fixture.service_id)
    .fetch_all(&pool)
    .await
    .unwrap();
    let exact_plan: Vec<_> = fixture
        .occurrences
        .iter()
        .map(|slot| {
            (
                slot.session_id,
                slot.practitioner_user_id,
                slot.starts_at,
                slot.ends_at,
            )
        })
        .collect();
    assert_eq!(booked, exact_plan);

    let (audit_actor, audit): (Option<Uuid>, Value) = sqlx::query_as(
        "SELECT actor_user_id,metadata FROM audit_events
         WHERE facility_id=$1 AND resource_id=$2 AND event_type='appointment.series_created'",
    )
    .bind(fixture.app.state().facility_id())
    .bind(series_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(audit_actor.is_none());
    assert_eq!(audit["service_identity_id"], fixture.worker.to_string());
    assert_eq!(audit["reviewer_user_id"], fixture.reviewer.to_string());
}

#[tokio::test]
async fn revocation_is_terminal_before_the_worker_can_publish() {
    let fixture = SchedulingFixture::new().await;
    fixture.set_automation(0, true).await;
    let schedule = fixture.stage().await;
    let (status, body) = fixture
        .send(
            Method::POST,
            &format!("{SCHEDULES}/{}/revoke", schedule.id),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{}", body["error"]["code"]);
    assert_eq!(body["data"]["state"], "cancelled");
    fixture.await_due(&schedule).await;
    assert_eq!(fixture.tick(fixture.worker).await, 0);
    assert_eq!(
        fixture.state(schedule.id).await,
        ("cancelled".into(), None, None)
    );
    let revoked_by: Uuid = sqlx::query_scalar(
        "SELECT revoked_by_user_id FROM appointment_series_schedule_grants
         WHERE facility_id=$1 AND schedule_id=$2 AND revoked_at IS NOT NULL",
    )
    .bind(fixture.app.state().facility_id())
    .bind(schedule.id)
    .fetch_one(&fixture.app.db_pool().await)
    .await
    .unwrap();
    assert_eq!(revoked_by, fixture.reviewer);
    assert_eq!(fixture.booking_counts().await, (0, 0));
}

#[tokio::test]
async fn newer_reviewer_permission_version_blocks_the_retained_grant() {
    let fixture = SchedulingFixture::new().await;
    fixture.set_automation(0, true).await;
    let schedule = fixture.stage().await;
    sqlx::query("UPDATE users SET permission_version=permission_version+1 WHERE id=$1")
        .bind(fixture.reviewer)
        .execute(&fixture.app.db_pool().await)
        .await
        .unwrap();
    fixture.await_due(&schedule).await;
    fixture.tick(fixture.worker).await;
    assert_eq!(
        fixture.state(schedule.id).await,
        ("blocked".into(), Some("authority_stale".into()), None)
    );
    assert_eq!(fixture.booking_counts().await, (0, 0));
}

#[tokio::test]
async fn disabling_then_reenabling_automation_cannot_reactivate_an_older_grant() {
    let fixture = SchedulingFixture::new().await;
    fixture.set_automation(0, true).await;
    let schedule = fixture.stage().await;
    fixture.set_automation(1, false).await;
    let (status, list) = fixture
        .send(
            Method::GET,
            &format!("{SCHEDULES}?patient_id={}", fixture.patient_id),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let listed = &list["data"][0];
    assert_eq!(listed["id"], schedule.id.to_string());
    assert_eq!(listed["state"], "staged");
    assert_eq!(listed["blocking_reason"], "authority_stale");
    assert!(listed["failure_code"].is_null());
    fixture.await_due(&schedule).await;
    fixture.tick(fixture.worker).await;
    assert_eq!(fixture.booking_counts().await, (0, 0));

    fixture.set_automation(2, true).await;
    fixture.tick(fixture.worker).await;
    assert_eq!(
        fixture.state(schedule.id).await,
        ("blocked".into(), Some("authority_stale".into()), None)
    );
    assert_eq!(fixture.booking_counts().await, (0, 0));
}

#[tokio::test]
async fn a_slot_lock_held_through_grant_expiry_prevents_partial_publication() {
    let fixture = SchedulingFixture::new().await;
    fixture.set_automation(0, true).await;
    let schedule = fixture.stage_with_validity(Duration::seconds(2)).await;
    let pool = fixture.app.db_pool().await;
    let mut lock = pool.begin().await.unwrap();
    let blocker: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut *lock)
        .await
        .unwrap();
    sqlx::query("SELECT id FROM clinic_sessions WHERE id=$1 FOR UPDATE")
        .bind(fixture.occurrences[0].session_id)
        .fetch_one(&mut *lock)
        .await
        .unwrap();

    // Start while the grant is valid and release after expiry, before the
    // worker's one-second lock timeout. Observe an actual PostgreSQL waiter.
    fixture
        .await_database_time(schedule.expires_at - Duration::milliseconds(800))
        .await;
    let (processed, ()) = tokio::join!(fixture.tick(fixture.worker), async {
        tokio::time::timeout(std::time::Duration::from_millis(650), async {
            loop {
                let waiting: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                                     WHERE datname=current_database()
                                       AND $1=ANY(pg_blocking_pids(pid)))",
                )
                .bind(blocker)
                .fetch_one(&pool)
                .await
                .unwrap();
                if waiting {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("publication attempts to lock the exact reviewed slot");
        fixture.await_database_time(schedule.expires_at).await;
        lock.commit().await.unwrap();
    });
    assert_eq!(processed, 1);
    assert_eq!(
        fixture.state(schedule.id).await,
        ("blocked".into(), Some("execution_expired".into()), None)
    );
    assert_eq!(fixture.booking_counts().await, (0, 0));
}
