//! Authored actual JSON DTO regressions, uncompiled/unrun here.
use hms_domain::laboratory_test_definitions::*;
use serde_json::json;
#[test]
fn absence_clear_and_set_remain_three_distinct_intents() {
    let absent: LaboratoryTestDefinitionChanges = serde_json::from_str("{\"name\":\"A\"}").unwrap();
    let cleared: LaboratoryTestDefinitionChanges =
        serde_json::from_str("{\"name\":\"A\",\"category\":null}").unwrap();
    assert!(absent.category.is_none());
    assert_eq!(cleared.category, Some(None));
    assert_ne!(
        serde_json::to_value(absent).unwrap(),
        serde_json::to_value(cleared).unwrap()
    );
}
#[test]
fn duplicate_and_unknown_fields_and_required_nulls_are_rejected() {
    for input in [
        r#"{"name":"A","name":"B"}"#,
        r#"{"category":null,"category":"chemistry"}"#,
        r#"{"name":null}"#,
        r#"{"price":1}"#,
    ] {
        assert!(serde_json::from_str::<LaboratoryTestDefinitionChanges>(input).is_err());
    }
}
#[test]
fn i64_cas_is_canonical_string_without_number_rounding() {
    for value in ["1", "9007199254740993", "9223372036854775807"] {
        assert!(parse_version(value).is_ok());
    }
    for value in ["0", "01", "-1", "+1", " 1", "1.0", "9223372036854775808"] {
        assert!(parse_version(value).is_err());
    }
    for version in [json!(1), json!("01"), json!("9223372036854775808")] {
        assert!(serde_json::from_value::<CorrectLaboratoryTestDefinitionRequest>(json!({"client_request_id":"ca719c68-5bed-4f0d-b220-9851824d3789","expected_version":version,"changes":{"name":"A"},"reason":"Review"})).is_err());
    }
}
#[test]
fn canonical_new_input_does_not_lowercase_units_or_normalize_unicode() {
    let input:CreateLaboratoryTestDefinitionRequest=serde_json::from_value(json!({"client_request_id":"ca719c68-5bed-4f0d-b220-9851824d3789","code":" u&e ","name":" Á ","category":" ","specimen_type":" serum ","result_unit":" mIU/L ","is_active":false,"reason":" Review "})).unwrap();
    let normalized = input.normalize().unwrap();
    assert_eq!(normalized.code, "U&E");
    assert_eq!(normalized.name, "Á");
    assert!(normalized.category.is_none());
    assert_eq!(normalized.result_unit.as_deref(), Some("mIU/L"));
    assert_eq!(code_key(" éıßaZ "), "éıßAZ");
}
#[test]
fn new_entry_bounds_control_characters_and_missing_nullable_fields_fail_closed() {
    let valid = json!({"client_request_id":"ca719c68-5bed-4f0d-b220-9851824d3789","code":"LOCAL","name":"A","category":null,"specimen_type":"blood","result_unit":null,"is_active":false,"reason":"Review"});
    for field in ["category", "result_unit", "is_active"] {
        let mut input = valid.clone();
        input.as_object_mut().unwrap().remove(field);
        assert!(serde_json::from_value::<CreateLaboratoryTestDefinitionRequest>(input).is_err());
    }
    for (field, value) in [
        ("name", json!("a".repeat(256))),
        ("specimen_type", json!("x\n")),
        ("code", json!("x y")),
        ("result_unit", json!("x".repeat(31))),
    ] {
        let mut input = valid.clone();
        input[field] = value;
        assert!(
            serde_json::from_value::<CreateLaboratoryTestDefinitionRequest>(input)
                .unwrap()
                .normalize()
                .is_err()
        );
    }
}
