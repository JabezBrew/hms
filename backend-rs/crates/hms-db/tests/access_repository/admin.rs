use chrono::{Duration, NaiveDate, Utc};
use hms_db::admin::{NewAuditEvent, NewPractitionerProfile, NewStaffAccount};
use hms_db::test_support::TestDatabase;
use hms_domain::admin::OrgUnitType;
use hms_domain::auth::WorkspaceRole;
use hms_domain::deployment::{DeploymentProfile, FeatureKey, PermissionCode};
use serde_json::json;
use uuid::Uuid;

#[tokio::test]
async fn feature_entitlements_are_facility_scoped_and_override_profile_defaults() {
    let (_database, pool) = TestDatabase::provisioned(DeploymentProfile::Hospital)
        .await
        .expect("hospital fixture is available");

    let facility_id = hms_db::facilities::facility_id_by_code(&pool, "HMS")
        .await
        .expect("facility query succeeds")
        .expect("facility exists");
    let owner_id = sqlx::query_scalar::<_, uuid::Uuid>(
        "SELECT id FROM users WHERE facility_id = $1 AND email = 'owner@hms.local'",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("owner exists");

    let baseline = hms_db::admin::list_feature_entitlements(&pool, facility_id)
        .await
        .expect("feature entitlements load");
    let nursing = baseline
        .iter()
        .find(|item| item.feature == FeatureKey::Nursing)
        .expect("nursing feature exists");
    assert!(nursing.profile_default);
    assert!(nursing.enabled);
    assert_eq!(nursing.override_enabled, None);

    let disabled = hms_db::admin::update_feature_entitlement(
        &pool,
        facility_id,
        FeatureKey::Nursing,
        false,
        owner_id,
        Some("feature-test".to_owned()),
    )
    .await
    .expect("feature entitlement updates")
    .expect("feature entitlement exists");
    assert!(!disabled.enabled);
    assert_eq!(disabled.override_enabled, Some(false));

    let effective =
        hms_db::admin::effective_feature_flags(&pool, facility_id, DeploymentProfile::Hospital)
            .await
            .expect("effective flags load");
    assert_eq!(effective.get(&FeatureKey::Nursing), Some(&false));

    let restored = hms_db::admin::delete_feature_entitlement(
        &pool,
        facility_id,
        FeatureKey::Nursing,
        owner_id,
        Some("feature-delete-test".to_owned()),
    )
    .await
    .expect("feature entitlement deletes")
    .expect("feature entitlement exists");
    assert!(restored.enabled);
    assert_eq!(restored.override_enabled, None);

    let effective_after_delete =
        hms_db::admin::effective_feature_flags(&pool, facility_id, DeploymentProfile::Hospital)
            .await
            .expect("effective flags load after delete");
    assert_eq!(
        effective_after_delete.get(&FeatureKey::Nursing),
        Some(&true)
    );

    assert!(
        hms_db::admin::list_feature_entitlements(&pool, uuid::Uuid::new_v4())
            .await
            .expect("cross-facility list succeeds")
            .is_empty()
    );
}

#[tokio::test]
async fn active_authorities_are_resolved_for_request_context() {
    let (_database, pool) = TestDatabase::provisioned(DeploymentProfile::Hospital)
        .await
        .expect("hospital fixture is available");

    let facility_id = hms_db::facilities::facility_id_by_code(&pool, "HMS")
        .await
        .expect("facility query succeeds")
        .expect("facility exists");
    let owner_id = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM users WHERE facility_id = $1 AND email = 'owner@hms.local'",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("owner exists");

    let authorities = hms_db::admin::active_authorities_for_user(&pool, facility_id, owner_id)
        .await
        .expect("active authorities resolve");
    assert!(authorities.iter().any(|authority| {
        authority.facility_id == facility_id
            && authority.permission_code == Some(PermissionCode::AdminAuthorityManage)
            && authority.scope.scope_type == "organization_unit"
            && authority.scope.scope_id.is_some()
    }));
    assert!(
        hms_db::admin::active_authorities_for_user(&pool, Uuid::new_v4(), owner_id)
            .await
            .expect("cross-facility authority query succeeds")
            .is_empty()
    );

    let facts = hms_db::admin::request_context_admin_facts(
        &pool,
        facility_id,
        owner_id,
        DeploymentProfile::Hospital,
    )
    .await
    .expect("request context admin facts resolve");
    assert_eq!(facts.feature_flags.get(&FeatureKey::Patients), Some(&true));
    assert!(facts.active_authorities.iter().any(|authority| {
        authority.facility_id == facility_id
            && authority.permission_code == Some(PermissionCode::AdminAuthorityManage)
            && authority.scope.scope_type == "organization_unit"
            && authority.scope.scope_id.is_some()
    }));
}

#[tokio::test]
async fn organization_unit_lists_can_filter_by_type_and_active_state() {
    let (_database, pool) = TestDatabase::provisioned(DeploymentProfile::Hospital)
        .await
        .expect("hospital fixture is available");

    let facility_id = hms_db::facilities::facility_id_by_code(&pool, "HMS")
        .await
        .expect("facility query succeeds")
        .expect("facility exists");

    let inactive_facility: Uuid=sqlx::query_scalar("INSERT INTO organization_units(id,facility_id,code,name,unit_type) VALUES(gen_random_uuid(),$1,'OLD_FACILITY','Closed Facility','facility') RETURNING id").bind(facility_id).fetch_one(&pool).await.expect("synthetic facility unit is created");
    sqlx::query("INSERT INTO organization_units(id,facility_id,code,name,unit_type) VALUES(gen_random_uuid(),$1,'SUPPORT_DEPT','Support Department','department')").bind(facility_id).execute(&pool).await.expect("synthetic department unit is created");
    sqlx::query("UPDATE organization_units SET is_active = false, version=version+1, updated_at=clock_timestamp() WHERE id = $1")
        .bind(inactive_facility)
        .execute(&pool)
        .await
        .expect("facility can be marked inactive");

    let facility_units = hms_db::admin::list_organization_units(
        &pool,
        facility_id,
        None,
        100,
        hms_db::admin::OrganizationUnitFilters {
            unit_type: Some(OrgUnitType::Facility),
            is_active: Some(true),
            ..Default::default()
        },
    )
    .await
    .expect("facility units list");

    assert!(!facility_units.is_empty());
    assert!(facility_units
        .iter()
        .all(|unit| unit.unit_type == OrgUnitType::Facility && unit.is_active));
    assert!(!facility_units
        .iter()
        .any(|unit| unit.id == inactive_facility));
}

#[tokio::test]
async fn audit_events_are_filtered_server_side() {
    let (_database, pool) = TestDatabase::provisioned(DeploymentProfile::Hospital)
        .await
        .expect("hospital fixture is available");

    let facility_id = hms_db::facilities::facility_id_by_code(&pool, "HMS")
        .await
        .expect("facility query succeeds")
        .expect("facility exists");
    let owner_id = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM users WHERE facility_id = $1 AND email = 'owner@hms.local'",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("owner exists");
    let patient_id = Uuid::new_v4();
    let invoice_id = Uuid::new_v4();

    hms_db::admin::insert_audit_event(
        &pool,
        NewAuditEvent {
            facility_id,
            actor_user_id: Some(owner_id),
            request_id: Some("audit-filter-patient".to_owned()),
            event_type: "patient.record.created".to_owned(),
            resource_type: "patient".to_owned(),
            resource_id: Some(patient_id),
            metadata: json!({}),
        },
    )
    .await
    .expect("patient audit event inserts");
    hms_db::admin::insert_audit_event(
        &pool,
        NewAuditEvent {
            facility_id,
            actor_user_id: Some(owner_id),
            request_id: Some("audit-filter-invoice".to_owned()),
            event_type: "billing.invoice.updated".to_owned(),
            resource_type: "invoice".to_owned(),
            resource_id: Some(invoice_id),
            metadata: json!({}),
        },
    )
    .await
    .expect("billing audit event inserts");

    let filters = hms_db::admin::AuditEventFilters {
        search: Some("invoice".to_owned()),
        action: Some("UPDATE".to_owned()),
        category: Some("BILLING".to_owned()),
        actor_user_id: Some(owner_id),
        resource_type: Some("invoice".to_owned()),
        start_date: Some(chrono::Utc::now().date_naive()),
        end_date: Some(chrono::Utc::now().date_naive()),
        timestamp_desc: true,
    };
    let events = hms_db::admin::list_audit_events(&pool, facility_id, None, 10, filters)
        .await
        .expect("filtered audit events load");

    assert_eq!(events.len(), 1);
    assert_eq!(events[0].event_type, "billing.invoice.updated");
    assert_eq!(events[0].resource_type, "invoice");
    assert_eq!(events[0].resource_id, Some(invoice_id));
}

#[tokio::test]
async fn audit_event_filters_and_actor_projection_respect_facility_scope() {
    use hms_db::admin::{list_audit_events, AuditEventFilters};

    let (_database, pool) = TestDatabase::provisioned(DeploymentProfile::Hospital)
        .await
        .expect("hospital fixture is available");
    let facility_id = hms_db::facilities::facility_id_by_code(&pool, "HMS")
        .await
        .expect("facility query succeeds")
        .expect("facility exists");
    let owner_id = Uuid::from_u128(hms_db::provision::OWNER_USER_ID);
    let other_facility = Uuid::new_v4();
    let other_actor = Uuid::new_v4();

    sqlx::query(
        "INSERT INTO facilities (id, code, name, deployment_profile)
         VALUES ($1, 'AUDIT-OTHER', 'Synthetic audit facility', 'hospital')",
    )
    .bind(other_facility)
    .execute(&pool)
    .await
    .expect("second facility inserts");
    sqlx::query(
        "INSERT INTO users (id, facility_id, email, display_name, password_hash)
         VALUES ($1, $2, 'synthetic-audit@hms.local', 'Synthetic Foreign Actor', 'placeholder')",
    )
    .bind(other_actor)
    .bind(other_facility)
    .execute(&pool)
    .await
    .expect("foreign actor inserts");

    for (facility, actor, resource_type, request_id) in [
        (facility_id, owner_id, "audit_fixture", "audit-local"),
        (
            facility_id,
            owner_id,
            "audit_fixture_extra",
            "audit-partial",
        ),
        (facility_id, other_actor, "audit_fixture", "audit-malformed"),
        (other_facility, owner_id, "audit_fixture", "audit-foreign"),
    ] {
        hms_db::admin::insert_audit_event(
            &pool,
            NewAuditEvent {
                facility_id: facility,
                actor_user_id: Some(actor),
                request_id: Some(request_id.to_owned()),
                event_type: "audit.fixture.created".to_owned(),
                resource_type: resource_type.to_owned(),
                resource_id: None,
                metadata: json!({}),
            },
        )
        .await
        .expect("audit event inserts");
    }

    let exact_resource = AuditEventFilters {
        resource_type: Some("audit_fixture".to_owned()),
        ..Default::default()
    };
    let events = list_audit_events(&pool, facility_id, None, 10, exact_resource.clone())
        .await
        .expect("scoped audit list");
    assert_eq!(events.len(), 2);
    let redacted = events
        .iter()
        .find(|event| event.request_id.as_deref() == Some("audit-malformed"))
        .expect("malformed audit row is retained");
    assert_eq!(redacted.actor_user_id, None);
    assert_eq!(redacted.actor_display_name, None);

    let local_actor = AuditEventFilters {
        actor_user_id: Some(owner_id),
        ..exact_resource.clone()
    };
    let matching = list_audit_events(&pool, facility_id, None, 10, local_actor)
        .await
        .expect("local actor audit list");
    assert_eq!(matching.len(), 1);
    assert_eq!(matching[0].request_id.as_deref(), Some("audit-local"));
    assert_eq!(matching[0].actor_user_id, Some(owner_id));

    for filters in [
        AuditEventFilters {
            actor_user_id: Some(other_actor),
            ..exact_resource.clone()
        },
        AuditEventFilters {
            search: Some("Synthetic Foreign Actor".to_owned()),
            ..exact_resource
        },
    ] {
        let unmatched = list_audit_events(&pool, facility_id, None, 10, filters)
            .await
            .expect("filters do not discover foreign identity");
        assert!(unmatched.is_empty());
    }
}

#[tokio::test]
async fn staff_accounts_and_practitioner_profiles_are_facility_scoped() {
    let (_database, pool) = TestDatabase::provisioned(DeploymentProfile::Hospital)
        .await
        .expect("hospital fixture is available");

    let facility_id = hms_db::facilities::facility_id_by_code(&pool, "HMS")
        .await
        .expect("facility query succeeds")
        .expect("facility exists");
    let owner_id = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM users WHERE facility_id = $1 AND email = 'owner@hms.local'",
    )
    .bind(facility_id)
    .fetch_one(&pool)
    .await
    .expect("owner exists");

    let staff = hms_db::admin::create_staff_account(
        &pool,
        NewStaffAccount {
            facility_id,
            email: "akosua.clinician@hms.local".to_owned(),
            display_name: "Akosua Clinician".to_owned(),
            initial_password_hash: "hashed-undisclosed-password".to_owned(),
            setup_token_hash: "hashed-setup-token".to_owned(),
            setup_token_expires_at: Utc::now() + Duration::minutes(30),
            department: "Clinical".to_owned(),
            position: "Medical Officer".to_owned(),
            workspace_role: Some(WorkspaceRole::Doctor),
            hire_date: NaiveDate::from_ymd_opt(2026, 5, 10).expect("valid hire date"),
            created_by_user_id: owner_id,
            practitioner_profile: Some(NewPractitionerProfile {
                license_number: "MDC/RN/0001".to_owned(),
                specialization: "Internal Medicine".to_owned(),
                qualification: "MBChB".to_owned(),
                fhir_practitioner_id: None,
            }),
        },
        Some("staff-create-test".to_owned()),
    )
    .await
    .expect("staff account is created");

    assert_eq!(staff.email, "akosua.clinician@hms.local");
    assert_eq!(staff.workspace_role, Some(WorkspaceRole::Doctor));
    assert!(staff.employee_id.starts_with("EMP-HMS-"));
    assert_eq!(staff.employee_id.rsplit('-').next().unwrap_or("").len(), 7);
    assert!(staff.is_active);
    assert!(staff.password_change_required);
    assert_eq!(
        staff
            .practitioner_profile
            .as_ref()
            .expect("practitioner profile exists")
            .license_number,
        "MDC/RN/0001"
    );
    let setup_token_count = sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL",
    )
    .bind(staff.user_id)
    .fetch_one(&pool)
    .await
    .expect("setup token count query succeeds");
    assert_eq!(setup_token_count, 1);
    let setup_event_count = sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM domain_events WHERE event_type = 'admin.staff_account_setup_requested' AND aggregate_id = $1",
    )
    .bind(staff.user_id)
    .fetch_one(&pool)
    .await
    .expect("setup event count query succeeds");
    assert_eq!(setup_event_count, 1);

    let updated_staff = hms_db::admin::update_staff_account(
        &pool,
        facility_id,
        staff.id,
        hms_domain::admin::UpdateStaffRequest {
            display_name: Some("Akosua Updated".to_owned()),
            department: Some("Emergency".to_owned()),
            position: Some("Emergency Physician".to_owned()),
            workspace_role: None,
        },
        owner_id,
        Some("staff-update-test".to_owned()),
    )
    .await
    .expect("staff account updates")
    .expect("staff account exists");
    assert_eq!(updated_staff.display_name, "Akosua Updated");
    assert_eq!(updated_staff.department, "Emergency");
    assert_eq!(updated_staff.position, "Emergency Physician");
    assert_eq!(updated_staff.workspace_role, Some(WorkspaceRole::Doctor));
    assert!(hms_db::admin::update_staff_account(
        &pool,
        Uuid::new_v4(),
        staff.id,
        hms_domain::admin::UpdateStaffRequest {
            display_name: Some("Cross Facility".to_owned()),
            department: None,
            position: None,
            workspace_role: Some(WorkspaceRole::Nurse),
        },
        owner_id,
        Some("staff-update-cross-facility-test".to_owned()),
    )
    .await
    .expect("cross-facility update succeeds")
    .is_none());

    let listed = hms_db::admin::list_staff_accounts(
        &pool,
        facility_id,
        None,
        10,
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .expect("staff list succeeds");
    assert!(listed.iter().any(|item| item.id == staff.id
        && item.display_name == "Akosua Updated"
        && item.workspace_role == Some(WorkspaceRole::Doctor)));

    let directory = hms_db::admin::list_staff_directory(&pool, facility_id, None, 10)
        .await
        .expect("staff directory succeeds");
    assert!(directory
        .iter()
        .any(|item| item.user_id == staff.user_id && item.display_name == "Akosua Updated"));
    assert!(directory
        .iter()
        .all(|item| json!(item).get("workspace_role").is_none()));
    for (requested, expected) in [
        (WorkspaceRole::Nurse, Some(WorkspaceRole::Nurse)),
        (WorkspaceRole::Automatic, None),
    ] {
        let updated = hms_db::admin::update_staff_account(
            &pool,
            facility_id,
            staff.id,
            hms_domain::admin::UpdateStaffRequest {
                display_name: None,
                department: None,
                position: None,
                workspace_role: Some(requested),
            },
            owner_id,
            None,
        )
        .await
        .expect("workspace selection updates")
        .expect("staff account exists");
        assert_eq!(updated.workspace_role, expected);
        assert_eq!(updated.permission_version, staff.permission_version);
        assert_eq!(updated.session_version, staff.session_version);
    }
    assert!(hms_db::admin::list_staff_accounts(
        &pool,
        Uuid::new_v4(),
        None,
        10,
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .expect("cross-facility list succeeds")
    .is_empty());

    let reset_token_hash = "hashed-reset-setup-token".to_owned();
    let prepared_reset = hms_db::admin::prepare_staff_password_reset_delivery(
        &pool,
        facility_id,
        staff.id,
        reset_token_hash.clone(),
        Utc::now() + Duration::minutes(30),
    )
    .await
    .expect("prepare password reset succeeds")
    .expect("staff account exists");
    assert_eq!(
        prepared_reset.password_change_required,
        staff.password_change_required
    );
    assert_eq!(prepared_reset.session_version, staff.session_version);
    let prepared_token_used_at = sqlx::query_scalar::<_, Option<chrono::DateTime<Utc>>>(
        "SELECT used_at FROM password_reset_tokens WHERE token_hash = $1",
    )
    .bind(&reset_token_hash)
    .fetch_one(&pool)
    .await
    .expect("prepared reset token state query succeeds");
    assert!(prepared_token_used_at.is_some());
    let current_hash: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1")
        .bind(staff.user_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    let premature_complete = hms_db::auth::complete_password_reset(
        &pool,
        &reset_token_hash,
        staff.user_id,
        &current_hash,
        "premature-password-hash",
    )
    .await
    .expect("premature reset completion check succeeds");
    assert!(!premature_complete);
    let forced_reset = hms_db::admin::finalize_staff_password_reset(
        &pool,
        facility_id,
        staff.id,
        owner_id,
        Some("staff-reset-test".to_owned()),
        &reset_token_hash,
    )
    .await
    .expect("finalize password reset succeeds")
    .expect("staff account exists");
    assert!(forced_reset.password_change_required);
    assert!(forced_reset.session_version > staff.session_version);
    let reset_token_count = sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL",
    )
    .bind(staff.user_id)
    .fetch_one(&pool)
    .await
    .expect("reset setup token count query succeeds");
    assert_eq!(reset_token_count, 1);
    let finalized_token_used_at = sqlx::query_scalar::<_, Option<chrono::DateTime<Utc>>>(
        "SELECT used_at FROM password_reset_tokens WHERE token_hash = $1",
    )
    .bind(&reset_token_hash)
    .fetch_one(&pool)
    .await
    .expect("finalized reset token state query succeeds");
    assert!(finalized_token_used_at.is_none());

    let updated_profile = hms_db::admin::upsert_practitioner_profile(
        &pool,
        facility_id,
        staff.id,
        owner_id,
        NewPractitionerProfile {
            license_number: "MDC/RN/0002".to_owned(),
            specialization: "Emergency Medicine".to_owned(),
            qualification: "MBChB, MWACP".to_owned(),
            fhir_practitioner_id: Some("Practitioner/hms-0002".to_owned()),
        },
        Some("staff-practitioner-test".to_owned()),
    )
    .await
    .expect("practitioner profile upsert succeeds")
    .expect("staff account exists");
    let practitioner_profile = updated_profile
        .practitioner_profile
        .as_ref()
        .expect("practitioner profile exists");
    assert_eq!(practitioner_profile.specialization, "Emergency Medicine");
    let practitioner_by_id =
        hms_db::admin::get_practitioner(&pool, facility_id, practitioner_profile.id)
            .await
            .expect("practitioner detail lookup succeeds")
            .expect("practitioner exists");
    assert_eq!(practitioner_by_id.id, practitioner_profile.id);
    assert_eq!(practitioner_by_id.staff_id, staff.id);
    assert_eq!(practitioner_by_id.license_number, "MDC/RN/0002");
    let practitioner_by_staff = hms_db::admin::get_practitioner(&pool, facility_id, staff.id)
        .await
        .expect("practitioner by staff lookup succeeds")
        .expect("practitioner exists by staff id");
    assert_eq!(practitioner_by_staff.id, practitioner_profile.id);
    assert!(
        hms_db::admin::get_practitioner(&pool, Uuid::new_v4(), practitioner_profile.id)
            .await
            .expect("cross-facility practitioner lookup succeeds")
            .is_none()
    );

    let matching_staff = hms_db::admin::list_staff_accounts(
        &pool,
        facility_id,
        None,
        25,
        Some("akosua".to_owned()),
        Some(true),
        Some(hms_domain::admin::StaffKind::Clinical),
        None,
        None,
    )
    .await
    .expect("staff search succeeds");
    assert_eq!(matching_staff.len(), 1);
    assert_eq!(matching_staff[0].id, staff.id);

    let matching_practitioners = hms_db::admin::list_practitioners(
        &pool,
        facility_id,
        None,
        25,
        Some("mdc/rn/0002".to_owned()),
        Some(true),
    )
    .await
    .expect("practitioner search succeeds");
    assert_eq!(matching_practitioners.len(), 1);
    assert_eq!(matching_practitioners[0].staff_id, staff.id);

    let deactivated = hms_db::admin::deactivate_staff_account(
        &pool,
        facility_id,
        staff.id,
        owner_id,
        Some("staff-deactivate-test".to_owned()),
    )
    .await
    .expect("deactivate succeeds")
    .expect("staff account exists");
    assert!(!deactivated.is_active);

    let active_directory = hms_db::admin::list_staff_directory(&pool, facility_id, None, 10)
        .await
        .expect("active staff directory succeeds");
    assert!(!active_directory
        .iter()
        .any(|item| item.user_id == staff.user_id));

    let reactivated = hms_db::admin::reactivate_staff_account(
        &pool,
        facility_id,
        staff.id,
        owner_id,
        Some("staff-reactivate-test".to_owned()),
    )
    .await
    .expect("reactivate succeeds")
    .expect("staff account exists");
    assert!(reactivated.is_active);
}
