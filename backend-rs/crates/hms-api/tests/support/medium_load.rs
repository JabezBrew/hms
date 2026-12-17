//! Disposable, read-workflow load fixture. Included only by the medium integration test.
use crate::support::{
    grant_test_feature, grant_test_patient_visibility, grant_test_permission, login_with_password,
    TestApp,
};
use argon2::{Argon2, PasswordHasher};
use hms_db::provision::{self, BaselineProvisioning, PerformanceSeedScale};
use hms_domain::auth::PatientDataVisibility as Visibility;
use hms_domain::deployment::{
    DeploymentProfile, FeatureKey as Feature, PermissionCode as Permission,
};
use password_hash::SaltString;
use rand_core::OsRng;
use serde_json::{json, Value};
use uuid::Uuid;

// Manage permissions here are the current API requirements for selected list reads.
// The admin account has no patient grants. Nobody inherits bootstrap-owner permissions.
struct Role {
    name: &'static str,
    permissions: &'static [Permission],
    features: &'static [Feature],
    visibility: &'static [Visibility],
}

const ROLES: &[Role] = &[
    Role {
        name: "NURSE",
        permissions: &[
            Permission::DashboardView,
            Permission::WardView,
            Permission::WardBoardViewAll,
            Permission::NursingTaskManage,
        ],
        features: &[Feature::Wards, Feature::Nursing],
        visibility: &[Visibility::Demographics, Visibility::FullClinical],
    },
    Role {
        name: "DOCTOR",
        permissions: &[
            Permission::ClinicalDocumentationView,
            Permission::AppointmentView,
            Permission::NursingTaskManage,
        ],
        features: &[
            Feature::Encounters,
            Feature::Appointments,
            Feature::Emergency,
        ],
        visibility: &[Visibility::Demographics, Visibility::FullClinical],
    },
    Role {
        name: "RECEPTION",
        permissions: &[Permission::AppointmentView],
        features: &[Feature::Appointments],
        visibility: &[Visibility::Demographics],
    },
    Role {
        name: "LAB",
        permissions: &[Permission::LaboratoryOrderManage],
        features: &[Feature::Laboratory],
        visibility: &[Visibility::Demographics, Visibility::Laboratory],
    },
    Role {
        name: "PHARMACY",
        permissions: &[Permission::InventoryView, Permission::PharmacyDispense],
        features: &[Feature::Inventory, Feature::Pharmacy],
        visibility: &[Visibility::Demographics, Visibility::Prescription],
    },
    Role {
        name: "BILLING",
        permissions: &[Permission::BillingView, Permission::NhisClaimManage],
        features: &[Feature::Billing, Feature::Nhis],
        visibility: &[Visibility::Demographics, Visibility::Billing],
    },
    Role {
        name: "ADMIN",
        permissions: &[
            Permission::DashboardView,
            Permission::AdminAuthorityManage,
            Permission::AdminStaffManage,
            Permission::SystemDeploymentCapabilitiesView,
        ],
        features: &[Feature::Admin],
        visibility: &[],
    },
];

pub(crate) async fn seed(app: &TestApp) -> Vec<(String, String)> {
    assert!(std::env::var_os("HMS_TEST_DATABASE_URL").is_none());
    assert!(matches!(
        std::env::var("HMS_PERF_SEED_SCALE").as_deref(),
        Ok("medium")
    ));
    assert!(!std::env::var("HMS_ENV").is_ok_and(|v| v.trim().eq_ignore_ascii_case("production")));
    let run = std::env::var("HMS_TEST_HOSPITAL_TEMPLATE")
        .ok()
        .and_then(|value| Uuid::parse_str(&value).ok())
        .expect("need the test-rust.py run identifier");
    let pool = app.db_pool().await;
    let isolated = sqlx::query_scalar::<_, bool>(
        "SELECT current_database() ~ $1
            AND NOT EXISTS (SELECT 1 FROM audit_events WHERE event_type='performance.seed.provisioned')",
    )
    .bind(format!("^hms_v2_test_{}_[0-9a-f]{{16}}$", run.simple()))
    .fetch_one(&pool)
    .await;
    assert!(
        matches!(isolated, Ok(true)),
        "need a fresh isolated database"
    );
    let baseline = BaselineProvisioning::hms_local(DeploymentProfile::Hospital);
    let facility = app.state().facility_id();
    assert!(facility == baseline.facility_id);
    assert!(
        provision::provision_performance_seed(
            &pool,
            &baseline,
            PerformanceSeedScale::Medium.config()
        )
        .await
        .is_ok(),
        "medium seed failed"
    );
    assert!(
        hms_db::search::rebuild_search_index_for_facility(&pool, facility)
            .await
            .is_ok(),
        "medium search index rebuild failed"
    );

    // The template had only two patients. Collect statistics after bulk loading
    // so the measured plans do not depend on when autoanalyze first wakes up.
    let stats = sqlx::query(
        "ANALYZE patients, patient_contexts, clinical_notes, patient_chronicle_read_models,
                 search_documents, beds, admission_cases, admission_placements, nursing_tasks,
                 lab_orders, lab_order_tests, lab_specimens, lab_results, inventory_items,
                 stock_batches, stock_movements, invoices, invoice_lines, payments",
    )
    .execute(&pool)
    .await;
    assert!(stats.is_ok(), "medium planner statistics failed");

    let mut tokens = Vec::with_capacity(ROLES.len());
    for role in ROLES {
        let user = Uuid::new_v4();
        let email = format!("{}@load.invalid", role.name.to_ascii_lowercase());
        let password = provision::generate_secret_token();
        let password_hash = Argon2::default()
            .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
            .expect("fixture password hashes")
            .to_string();
        let created = sqlx::query(
            "INSERT INTO users (id, facility_id, email, display_name, password_hash)
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(user)
        .bind(facility)
        .bind(&email)
        .bind(role.name)
        .bind(password_hash)
        .execute(&pool)
        .await;
        assert!(created.is_ok(), "synthetic account creation failed");

        grant_test_permission(app, user, Permission::AuthMeView).await;
        grant_test_permission(app, user, Permission::NotificationView).await;
        grant_test_feature(app, user, Feature::Dashboards).await;
        if role.visibility.contains(&Visibility::Demographics) {
            grant_test_permission(app, user, Permission::PatientDemographicsView).await;
            grant_test_feature(app, user, Feature::Patients).await;
        }
        for &permission in role.permissions {
            grant_test_permission(app, user, permission).await;
        }
        for &feature in role.features {
            grant_test_feature(app, user, feature).await;
        }
        for &visibility in role.visibility {
            grant_test_patient_visibility(app, user, visibility).await;
        }
        if role.name == "DOCTOR" {
            // The shared seed assigns cases to the owner. Give this doctor workflow
            // evidence only for synthetic patients with a complete 40-note history.
            let assigned = sqlx::query(
                "INSERT INTO patient_contexts (id, facility_id, user_id, patient_id, context_kind, label)
                 SELECT gen_random_uuid(), $1, $2, p.id, 'assigned', 'performance-seed'
                 FROM patients p JOIN clinical_notes n
                   ON n.facility_id=p.facility_id AND n.patient_id=p.id
                 WHERE p.facility_id=$1 AND p.patient_code ~ '^PERF-[0-9]{6}$'
                 GROUP BY p.id HAVING count(*)=40",
            )
            .bind(facility)
            .bind(user)
            .execute(&pool)
            .await;
            assert!(
                assigned.is_ok_and(|r| r.rows_affected() == 200),
                "wrong Chronicle cohort"
            );
        }

        // Exercise the ordinary password flow and signed WebAuthn ceremonies
        // for privileged accounts. Only the access token reaches the local k6 child.
        let (token, _, _) = login_with_password(app.clone(), &email, &password).await;
        tokens.push((format!("HMS_LOAD_{}_ACCESS_TOKEN", role.name), token));
    }
    assert!(
        hms_db::dashboard::refresh_dashboard_projection(
            &pool,
            facility,
            DeploymentProfile::Hospital
        )
        .await
        .is_ok(),
        "medium dashboard projection failed"
    );
    tokens
}

/// Count actual performance rows, excluding the Hospital template's two baseline patients.
pub(crate) async fn seed_counts(app: &TestApp) -> Value {
    let (patients, notes): (i64, i64) = sqlx::query_as(
        "SELECT count(DISTINCT p.id), count(n.id)
         FROM patients p LEFT JOIN clinical_notes n
           ON n.facility_id=p.facility_id AND n.patient_id=p.id
         WHERE p.facility_id=$1 AND p.patient_code ~ '^PERF-[0-9]{6}$'",
    )
    .bind(app.state().facility_id())
    .fetch_one(&app.db_pool().await)
    .await
    .ok()
    .expect("medium row counts available");
    assert_eq!((patients, notes), (2_500, 8_000));
    json!({"scale": "medium", "patients": patients, "clinical_notes": notes})
}

#[test]
fn load_accounts_keep_privileged_and_clinical_access_separate() {
    use hms_domain::auth::is_privileged_permission;
    let mut roles = std::collections::HashSet::new();
    for role in ROLES {
        assert!(roles.insert(role.name));
        let privileged: Vec<_> = role
            .permissions
            .iter()
            .copied()
            .filter(is_privileged_permission)
            .collect();
        let expected: &[Permission] = match role.name {
            "BILLING" => &[Permission::NhisClaimManage],
            "ADMIN" => &[
                Permission::AdminAuthorityManage,
                Permission::AdminStaffManage,
            ],
            _ => &[],
        };
        assert_eq!(privileged, expected);
        assert_eq!(role.visibility.is_empty(), role.name == "ADMIN");
        assert_eq!(
            role.visibility.contains(&Visibility::FullClinical),
            matches!(role.name, "DOCTOR" | "NURSE")
        );
        assert_eq!(
            role.permissions
                .contains(&Permission::ClinicalDocumentationView),
            role.name == "DOCTOR"
        );
    }
    assert_eq!(roles.len(), 7);
}
