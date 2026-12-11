//! Required rule strings only; these types never confer command authority.
use hms_domain::laboratory::{
    LabOrderVerificationEligibility, LabResultListItem, LabResultVerificationEligibility,
};
use serde_json::json;

#[test]
fn rule_enums_are_closed_and_keep_result_and_order_terminal_states_distinct() {
    for state in ["eligible", "own_entry", "already_verified", "unavailable"] {
        let parsed: LabResultVerificationEligibility =
            serde_json::from_value(json!(state)).unwrap();
        assert_eq!(serde_json::to_value(parsed).unwrap(), json!(state));
    }
    for state in ["eligible", "own_entry", "no_pending_results", "unavailable"] {
        let parsed: LabOrderVerificationEligibility = serde_json::from_value(json!(state)).unwrap();
        assert_eq!(serde_json::to_value(parsed).unwrap(), json!(state));
    }
    for value in [
        json!(null),
        json!(true),
        json!(""),
        json!("Eligible"),
        json!("no_pending_results"),
    ] {
        assert!(serde_json::from_value::<LabResultVerificationEligibility>(value).is_err());
    }
    for value in [
        json!(null),
        json!(false),
        json!(""),
        json!("already_verified"),
    ] {
        assert!(serde_json::from_value::<LabOrderVerificationEligibility>(value).is_err());
    }
}

#[test]
fn current_result_observation_requires_both_non_null_eligibility_fields() {
    let source = json!({"id":"10000000-0000-0000-0000-000000000001","order_id":"10000000-0000-0000-0000-000000000002",
        "specimen_id":"10000000-0000-0000-0000-000000000003","patient_id":"10000000-0000-0000-0000-000000000004",
        "patient_code":"SYNTHETIC","test_id":"10000000-0000-0000-0000-000000000005","test_name":"Synthetic",
        "value":"Synthetic","unit":null,"status":"entered","is_critical":false,"entered_at":"2026-11-04T00:00:00Z","verified_at":null,
        "verification_eligibility":"eligible","order_verification_eligibility":"eligible",
        "ordered_definition":{"state":"legacy_unknown","catalog_version":null,"captured_at":null,"code":null,"name":null,"category":null,"specimen_type":null,"result_unit":null}});
    // The independent proposal ignores the future snapshot field; the combined
    // snapshot DTO must decode this exact explicit unknown object instead.
    assert!(serde_json::from_value::<LabResultListItem>(source.clone()).is_ok());
    for field in ["verification_eligibility", "order_verification_eligibility"] {
        let mut absent = source.clone();
        absent.as_object_mut().unwrap().remove(field);
        assert!(serde_json::from_value::<LabResultListItem>(absent).is_err());
        for invalid in [
            json!(null),
            json!(false),
            json!("unknown"),
            json!({"state":"eligible"}),
        ] {
            let mut malformed = source.clone();
            malformed[field] = invalid;
            assert!(serde_json::from_value::<LabResultListItem>(malformed).is_err());
        }
    }
}
