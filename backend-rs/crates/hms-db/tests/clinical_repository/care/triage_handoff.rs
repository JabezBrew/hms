use chrono::{Duration, Utc};
use hms_db::{
    auth::{self, NewRefreshSession},
    care::{
        self,
        lifecycle::{CareActor, CareLifecycleError},
        triage_handoff::{self as handoff, HandoffError},
        NewTriage, NewVisit,
    },
    clinical::prescription_courses::{PrescriptionActor, PrescriptionAuthorization},
    provision,
    test_support::TestDb,
};
use hms_domain::{
    care::{TriageAcuity, TriageAssessmentRequest, TriageClinicHandoffRequest},
    deployment::{DeploymentProfile, FeatureKey, PermissionCode},
};
use uuid::Uuid;

async fn actors(db: &TestDb, user_id: Uuid) -> anyhow::Result<(CareActor, CareActor)> {
    let facility_id = db.facility_id();
    let (session_version, permission_version) = sqlx::query_as(
        "SELECT session_version, permission_version FROM users WHERE facility_id=$1 AND id=$2",
    )
    .bind(facility_id)
    .bind(user_id)
    .fetch_one(db.pool())
    .await?;
    let session_id = Uuid::new_v4();
    let now = Utc::now();
    let valid_until = now + Duration::minutes(15);
    auth::insert_refresh_session(
        db.pool(),
        &NewRefreshSession {
            token_hash: Uuid::new_v4().to_string(),
            csrf_token_hash: Uuid::new_v4().to_string(),
            session_id,
            session_family_id: session_id,
            rotated_from_session_id: None,
            user_id,
            facility_id,
            session_version,
            permission_version_at_issue: permission_version,
            session_started_at: now,
            expires_at: valid_until,
            idle_expires_at: valid_until,
            absolute_expires_at: valid_until,
            device_label: None,
        },
    )
    .await?;
    let policy = hms_db::network::get_policy(db.pool(), facility_id).await?;
    let identity = PrescriptionActor {
        facility_id,
        user_id,
        request_id: None,
        authorization: Some(PrescriptionAuthorization {
            ordinary_reauth_required: false,
            original_password_verified_at: None,
            session_id,
            session_version,
            permission_version,
            active_profile: DeploymentProfile::Hospital,
            valid_until,
            resolved_network_policy_version: Some(policy.version),
        }),
    };
    let actor = |permission, feature| CareActor {
        identity: identity.clone(),
        permission,
        feature,
    };
    Ok((
        actor(PermissionCode::NursingTaskManage, FeatureKey::Emergency),
        actor(PermissionCode::AppointmentManage, FeatureKey::Appointments),
    ))
}

fn rejected<T>(result: anyhow::Result<T>) -> anyhow::Error {
    result.err().expect("handoff operation should be denied")
}

#[tokio::test]
async fn recovery_binds_clinician_patient_key_and_live_session() -> anyhow::Result<()> {
    assert!(
        std::env::var_os("HMS_TEST_DATABASE_URL").is_none(),
        "changing the second clinician's permissions requires an isolated test database"
    );
    let db = TestDb::hospital().await?;
    let pool = db.pool();
    let facility_id = db.facility_id();
    let created_by_user_id = db.owner_user_id();
    let patient_id = db.scenario("handoff").registered_patient().await?.id;
    let other_patient = db.scenario("other").registered_patient().await?.id;
    let visit_id = Uuid::new_v4();
    let triage_id = Uuid::new_v4();
    let clinic_id = Uuid::from_u128(provision::DEFAULT_CLINIC_ID);
    let original = actors(&db, created_by_user_id).await?;
    care::create_emergency_visit_with_triage(
        pool,
        original.0.clone(),
        NewVisit {
            id: visit_id,
            facility_id,
            patient_id,
            appointment_id: None,
            clinic_id: Some(clinic_id),
            created_by_user_id,
        },
        NewTriage {
            id: triage_id,
            facility_id,
            visit_id,
            patient_id,
            acuity: TriageAcuity::Urgent,
            created_by_user_id,
        },
    )
    .await?;
    care::assess_triage_authorized(
        pool,
        original.0.clone(),
        triage_id,
        TriageAssessmentRequest {
            acuity: Some(TriageAcuity::Urgent),
            notes: None,
        },
    )
    .await?
    .expect("triage completed");

    let key = Uuid::new_v4();
    let starts_at = Utc::now() + Duration::days(1);
    let input = TriageClinicHandoffRequest {
        client_request_id: key,
        clinic_id,
        service_id: Uuid::from_u128(provision::DEFAULT_APPOINTMENT_TYPE_GENERAL_ID),
        session_id: None,
        practitioner_user_id: None,
        starts_at,
        ends_at: starts_at + Duration::minutes(30),
        overbook_reason: None,
        manual_booking_reason: Some("Synthetic handoff".into()),
    };
    let book = |who: &(CareActor, CareActor)| {
        handoff::book(
            pool,
            who.0.clone(),
            who.1.clone(),
            triage_id,
            patient_id,
            input.clone(),
        )
    };
    let recover = |who: &(CareActor, CareActor), patient, request| {
        handoff::receipt(
            pool,
            who.0.clone(),
            who.1.clone(),
            triage_id,
            patient,
            request,
        )
    };
    let saved = book(&original).await?;
    assert!(recover(&original, patient_id, key)
        .await?
        .is_some_and(|r| r.appointment_id == saved.appointment_id));
    assert!(recover(&original, patient_id, Uuid::new_v4())
        .await?
        .is_none());
    let wrong_patient = rejected(recover(&original, other_patient, key).await);
    assert_eq!(
        wrong_patient.downcast_ref::<HandoffError>(),
        Some(&HandoffError::NotFound)
    );

    // This clinician is authorized for the same source and both actions.
    // Seeing the linked appointment must not expose another actor's original.
    let colleague_id = Uuid::from_u128(provision::LIMITED_USER_ID);
    sqlx::query("UPDATE users SET password_change_required=false WHERE id=$1 AND facility_id=$2")
        .bind(colleague_id)
        .bind(facility_id)
        .execute(pool)
        .await?;
    sqlx::query(
        "INSERT INTO user_permissions(user_id,permission_code) VALUES
         ($1,'nursing.task.manage'),($1,'appointment.manage'),($1,'patient.demographics.view')
         ON CONFLICT DO NOTHING",
    )
    .bind(colleague_id)
    .execute(pool)
    .await?;
    sqlx::query(
        "INSERT INTO user_features(user_id,feature_key) VALUES
        ($1,'emergency'),($1,'appointments'),($1,'encounters') ON CONFLICT DO NOTHING",
    )
    .bind(colleague_id)
    .execute(pool)
    .await?;
    sqlx::query(
        "INSERT INTO user_patient_visibility(user_id,visibility)
         VALUES ($1,'demographics') ON CONFLICT DO NOTHING",
    )
    .bind(colleague_id)
    .execute(pool)
    .await?;
    let colleague = actors(&db, colleague_id).await?;
    let current = handoff::current(
        pool,
        colleague.0.clone(),
        colleague.1.clone(),
        triage_id,
        patient_id,
    )
    .await?;
    assert!(current.is_some_and(|r| r.appointment_id == saved.appointment_id));
    assert!(recover(&colleague, patient_id, key).await?.is_none());
    let replay = rejected(book(&colleague).await);
    assert_eq!(
        replay.downcast_ref::<HandoffError>(),
        Some(&HandoffError::AlreadyBooked)
    );

    let session_id = original
        .0
        .identity
        .authorization
        .as_ref()
        .unwrap()
        .session_id;
    assert!(
        auth::revoke_user_session(pool, facility_id, created_by_user_id, session_id, "logout")
            .await?
    );
    for denied in [
        rejected(recover(&original, patient_id, key).await),
        rejected(book(&original).await),
    ] {
        assert_eq!(
            denied.downcast_ref::<CareLifecycleError>(),
            Some(&CareLifecycleError::Unavailable)
        );
    }
    Ok(())
}
