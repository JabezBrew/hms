//! Exercise both orders of the actual privileged HTTP change and a repository
//! writer already past the request authorization step. Handshake through the
//! PostgreSQL lock graph, never a guessed delay.
use super::*;
use hms_db::provision::{DEFAULT_PRICE_CONSULTATION_ID, OWNER_USER_ID, PATIENT_ONE_ID};
use hms_domain::care::TriageAcuity;
use std::time::Duration as StdDuration;

#[derive(Clone, Copy)]
enum Work {
    Triage,
    Invoice,
}

impl Work {
    fn service(self) -> &'static str {
        match self {
            Self::Triage => "emergency",
            Self::Invoice => "billing",
        }
    }

    fn table(self) -> &'static str {
        match self {
            Self::Triage => "triage_queue",
            Self::Invoice => "invoices",
        }
    }

    async fn write(
        self,
        pool: hms_db::PgPool,
        facility_id: Uuid,
        visit: Uuid,
    ) -> anyhow::Result<()> {
        let patient_id = Uuid::from_u128(PATIENT_ONE_ID);
        let actor = Uuid::from_u128(OWNER_USER_ID);
        match self {
            Self::Triage => {
                hms_db::care::create_triage(
                    &pool,
                    hms_db::care::NewTriage {
                        id: Uuid::new_v4(),
                        facility_id,
                        visit_id: visit,
                        patient_id,
                        acuity: TriageAcuity::Urgent,
                        created_by_user_id: actor,
                    },
                )
                .await?;
            }
            Self::Invoice => {
                hms_db::billing::create_invoice(
                    &pool,
                    hms_db::billing::NewInvoice {
                        id: Uuid::new_v4(),
                        facility_id,
                        patient_id,
                        encounter_id: None,
                        visit_id: None,
                        admission_case_id: None,
                        service_price_id: Uuid::from_u128(DEFAULT_PRICE_CONSULTATION_ID),
                        quantity: 1,
                        invoice_number: "SYNTHETIC-RACE".to_owned(),
                        source_type: None,
                        source_id: None,
                        is_auto_generated: false,
                        actor_user_id: actor,
                    },
                )
                .await?;
            }
        }
        Ok(())
    }
}

async fn waiter(pool: &hms_db::PgPool, blocker: i32) -> i32 {
    tokio::time::timeout(StdDuration::from_secs(3), async {
        loop {
            let waiting: Option<i32> = sqlx::query_scalar(
                "SELECT pid FROM pg_stat_activity WHERE datname=current_database()
                 AND $1=ANY(pg_blocking_pids(pid)) LIMIT 1",
            )
            .bind(blocker)
            .fetch_optional(pool)
            .await
            .unwrap();
            if let Some(pid) = waiting {
                return pid;
            }
            tokio::time::sleep(StdDuration::from_millis(10)).await;
        }
    })
    .await
    .expect("both writers must meet at the facility gate")
}

async fn exercise(work: Work, shutdown_first: bool) {
    let app = app().await;
    let pool = app.db_pool().await;
    let facility = app.state().facility_id();
    enroll_owner_test_passkey(&app).await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    if matches!(work, Work::Invoice) {
        set_service(&app, &token, "nhis", Some(false), StatusCode::OK).await;
    }
    let visit = Uuid::new_v4();
    if matches!(work, Work::Triage) {
        sqlx::query(
            "INSERT INTO visits(id, facility_id, patient_id, status) VALUES($1,$2,$3,'waiting')",
        )
        .bind(visit)
        .bind(facility)
        .bind(Uuid::from_u128(PATIENT_ONE_ID))
        .execute(&pool)
        .await
        .unwrap();
    }
    let held_table = if shutdown_first {
        "facility_feature_entitlements"
    } else {
        work.table()
    };
    // PostgreSQL runs same-kind triggers in alphabetical order. Pause after
    // the actual service guard while both changes are still reversible.
    sqlx::raw_sql(&format!(
        "CREATE FUNCTION pause_service_write() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN PERFORM pg_advisory_xact_lock(790079); RETURN NULL; END $$;
         CREATE TRIGGER zz_pause_service_write AFTER INSERT OR UPDATE ON {held_table}
             FOR EACH ROW EXECUTE FUNCTION pause_service_write();"
    ))
    .execute(&pool)
    .await
    .unwrap();
    let mut barrier = pool.begin().await.unwrap();
    let holder: i32 =
        sqlx::query_scalar("SELECT pg_backend_pid() FROM pg_advisory_xact_lock(790079)")
            .fetch_one(&mut *barrier)
            .await
            .unwrap();
    let shutdown = async {
        let status = if shutdown_first {
            StatusCode::OK
        } else {
            StatusCode::CONFLICT
        };
        set_service(&app, &token, work.service(), Some(false), status).await
    };
    let writer = work.write(pool.clone(), facility, visit);
    let release = async {
        let leader = waiter(&pool, holder).await;
        waiter(&pool, leader).await;
        barrier.commit().await.unwrap();
    };
    if shutdown_first {
        let queued_writer = async {
            waiter(&pool, holder).await;
            writer.await
        };
        let (_, result, ()) = tokio::join!(shutdown, queued_writer, release);
        let error = result.unwrap_err();
        let reason = error
            .downcast_ref::<sqlx::Error>()
            .and_then(sqlx::Error::as_database_error)
            .and_then(|error| error.constraint());
        assert_eq!(reason, Some("hms_service_unavailable"));
    } else {
        let queued_shutdown = async {
            waiter(&pool, holder).await;
            shutdown.await
        };
        let (result, response, ()) = tokio::join!(writer, queued_shutdown, release);
        result.unwrap();
        assert_eq!(response["error"]["code"], "feature_open_work");
    }
    let (persisted, enabled): (bool, bool) = sqlx::query_as(&format!(
        "SELECT EXISTS(SELECT FROM {} WHERE facility_id=$1),
          COALESCE((SELECT enabled FROM facility_feature_entitlements
                    WHERE facility_id=$1 AND feature_key=$2), true)",
        work.table()
    ))
    .bind(facility)
    .bind(work.service())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(persisted, !shutdown_first);
    assert_eq!(enabled, persisted);
    if matches!(work, Work::Triage) {
        let status: String = sqlx::query_scalar("SELECT status FROM visits WHERE id=$1")
            .bind(visit)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            status,
            if shutdown_first {
                "waiting"
            } else {
                "in_triage"
            }
        );
    }
}

#[tokio::test]
async fn pending_invoice_prevents_billing_shutdown() {
    exercise(Work::Invoice, false).await;
}

#[tokio::test]
async fn billing_shutdown_rejects_queued_invoice() {
    exercise(Work::Invoice, true).await;
}

#[tokio::test]
async fn pending_triage_prevents_emergency_shutdown() {
    exercise(Work::Triage, false).await;
}

#[tokio::test]
async fn emergency_shutdown_rejects_queued_triage() {
    exercise(Work::Triage, true).await;
}

#[tokio::test]
async fn inpatient_shutdown_distinguishes_paused_and_retired_doses() {
    let app = app().await;
    enroll_owner_test_passkey(&app).await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let pool = app.db_pool().await;
    let dose: Uuid = sqlx::query_scalar(
        "WITH prior AS (
             INSERT INTO admission_cases(id,facility_id,patient_id,ward_id,status,discharged_at)
             VALUES(gen_random_uuid(),$1,$2,$3,'discharged',now())
             RETURNING id,facility_id,patient_id
         )
         INSERT INTO medication_administrations(
             id,facility_id,admission_case_id,patient_id,medication_name,scheduled_at,status,prescription_held
         )
         SELECT gen_random_uuid(),facility_id,id,patient_id,'Synthetic dose',now(),'held',true FROM prior
         RETURNING id",
    )
    .bind(app.state().facility_id())
    .bind(Uuid::from_u128(PATIENT_ONE_ID))
    .bind(Uuid::from_u128(hms_db::provision::DEFAULT_WARD_ID))
    .fetch_one(&pool)
    .await
    .unwrap();
    let denied = set_service(
        &app,
        &token,
        "admissions",
        Some(false),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(denied["error"]["code"], "feature_open_work");
    sqlx::query("UPDATE medication_administrations SET prescription_held=false WHERE id=$1")
        .bind(dose)
        .execute(&pool)
        .await
        .unwrap();
    set_service(&app, &token, "admissions", Some(false), StatusCode::OK).await;
}
