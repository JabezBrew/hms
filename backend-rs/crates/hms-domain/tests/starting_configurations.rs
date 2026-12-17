use hms_domain::capabilities::{
    deployment_capabilities, deployment_capabilities_from_features,
    feature_flags_for_configuration, feature_flags_for_profile, starting_configuration_for_profile,
    StartingConfiguration, ALL_FEATURES, ALL_PROFILES,
};
use hms_domain::deployment::{DeploymentProfile, FeatureKey, PermissionCode};
use uuid::Uuid;

#[test]
fn every_existing_profile_keeps_its_service_defaults() {
    use DeploymentProfile::*;
    use FeatureKey::*;

    let outpatient = feature_flags_for_configuration(StartingConfiguration::Outpatient);
    let hospital = feature_flags_for_configuration(StartingConfiguration::Hospital);
    assert_eq!(outpatient.len(), ALL_FEATURES.len());
    assert_eq!(hospital.len(), ALL_FEATURES.len());
    for feature in ALL_FEATURES {
        assert!(hospital[&feature]);
        assert_eq!(
            outpatient[&feature],
            !matches!(
                feature,
                Wards | Admissions | Nursing | DepartmentRosters | Emergency
            )
        );
    }

    for profile in ALL_PROFILES {
        let expected = match profile {
            ChpsCompound | HealthCenter | Clinic => StartingConfiguration::Outpatient,
            Hospital | DistrictHospital | RegionalHospital | TeachingHospital | HospitalNetwork => {
                StartingConfiguration::Hospital
            }
        };
        assert_eq!(starting_configuration_for_profile(profile), expected);
        let flags = feature_flags_for_profile(profile);
        match profile {
            ChpsCompound => {
                for feature in ALL_FEATURES {
                    assert_eq!(
                        flags[&feature],
                        matches!(
                            feature,
                            Patients
                                | Appointments
                                | Encounters
                                | Pharmacy
                                | Inventory
                                | Referrals
                                | Dashboards
                        )
                    );
                }
            }
            Clinic | HealthCenter => assert_eq!(flags, outpatient),
            _ => assert_eq!(flags, hospital),
        }
    }
}

#[test]
fn emergency_can_operate_without_inpatient_care_and_vice_versa() {
    for (profile, emergency) in [
        (DeploymentProfile::Clinic, true),
        (DeploymentProfile::Hospital, false),
    ] {
        let mut features = feature_flags_for_profile(profile);
        features.insert(FeatureKey::Emergency, emergency);
        let capabilities =
            deployment_capabilities_from_features(profile, Uuid::nil(), "TEST", features);
        assert_eq!(capabilities.features[&FeatureKey::Nursing], !emergency);
        assert_eq!(capabilities.features[&FeatureKey::Admissions], !emergency);
        assert_eq!(capabilities.features[&FeatureKey::Wards], !emergency);
        assert_eq!(
            capabilities
                .navigation
                .groups
                .iter()
                .flat_map(|g| &g.items)
                .any(|item| item.feature == FeatureKey::Emergency),
            emergency
        );
        assert_eq!(
            capabilities
                .permissions
                .iter()
                .filter(|&&permission| permission == PermissionCode::NursingTaskManage)
                .count(),
            1
        );
    }
}

#[test]
fn template_selection_preserves_classification_and_terminology_at_one_site() {
    use DeploymentProfile::*;
    for profile in ALL_PROFILES {
        let capabilities = deployment_capabilities(profile, Uuid::nil(), "TEST");
        assert_eq!(capabilities.deployment_profile, profile);
        assert_eq!(
            capabilities.terminology["service_line"],
            match profile {
                TeachingHospital => "Sub-BMC",
                RegionalHospital | Hospital => "Directorate",
                _ => "Service Line",
            }
        );
        for key in ["facility_switcher", "multi_facility_mode"] {
            assert!(!capabilities.capabilities.contains_key(key));
        }
    }
}

#[test]
fn effective_services_drive_navigation_and_capabilities_without_reclassifying_the_facility() {
    let profile = DeploymentProfile::HealthCenter;
    let mut features = feature_flags_for_profile(profile);
    for feature in [
        FeatureKey::Wards,
        FeatureKey::Admissions,
        FeatureKey::Nursing,
    ] {
        features.insert(feature, true);
    }
    features.insert(FeatureKey::Laboratory, false);
    let effective = deployment_capabilities_from_features(profile, Uuid::nil(), "TEST", features);
    assert_eq!(effective.deployment_profile, profile);
    assert_eq!(effective.profile_label, "Health Center");
    assert!(effective
        .permissions
        .contains(&PermissionCode::AdmissionManage));
    assert!(!effective
        .permissions
        .contains(&PermissionCode::LaboratoryOrderManage));
    let items = effective
        .navigation
        .groups
        .iter()
        .flat_map(|group| &group.items);
    let visible: Vec<_> = items.map(|item| item.feature).collect();
    assert!(visible.contains(&FeatureKey::Admissions));
    assert!(!visible.contains(&FeatureKey::Laboratory));
}
