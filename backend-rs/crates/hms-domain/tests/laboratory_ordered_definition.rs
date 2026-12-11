//! New response observation only; existing numeric reviewed-version inputs stay separate.
use hms_domain::laboratory::LabOrderedDefinition;
use serde_json::{json, Value};

fn captured(version: Value) -> Value {
    json!({"state":"captured","catalog_version":version,"captured_at":"2026-11-04T12:00:00Z",
        "code":"  LEGACY_%  ","name":"","category":null,"specimen_type":" ","result_unit":null})
}

#[test]
fn ordered_definition_closed_eight_fields_and_exact_positive_i64_decimal_string() {
    for version in ["1", "9007199254740993", "9223372036854775807"] {
        let source = captured(json!(version));
        let parsed: LabOrderedDefinition = serde_json::from_value(source.clone()).unwrap();
        assert_eq!(serde_json::to_value(parsed).unwrap(), source);
    }
    for invalid in [
        json!(1),
        json!(null),
        json!("0"),
        json!("-1"),
        json!("01"),
        json!("+1"),
        json!("1.0"),
        json!(" 1"),
        json!("9223372036854775808"),
    ] {
        assert!(serde_json::from_value::<LabOrderedDefinition>(captured(invalid)).is_err());
    }
    let mut source = captured(json!("1"));
    for field in [
        "state",
        "catalog_version",
        "captured_at",
        "code",
        "name",
        "category",
        "specimen_type",
        "result_unit",
    ] {
        let mut missing = source.clone();
        missing.as_object_mut().unwrap().remove(field);
        assert!(serde_json::from_value::<LabOrderedDefinition>(missing).is_err());
    }
    source["actor"] = json!("synthetic");
    assert!(serde_json::from_value::<LabOrderedDefinition>(source).is_err());
}

#[test]
fn ordered_definition_unknown_is_explicitly_null_and_never_inferred_from_aliases() {
    let source = json!({"state":"legacy_unknown","catalog_version":null,"captured_at":null,
        "code":null,"name":null,"category":null,"specimen_type":null,"result_unit":null});
    let parsed: LabOrderedDefinition = serde_json::from_value(source.clone()).unwrap();
    assert_eq!(serde_json::to_value(parsed).unwrap(), source);
    for field in [
        "catalog_version",
        "captured_at",
        "code",
        "name",
        "category",
        "specimen_type",
        "result_unit",
    ] {
        let mut mixed = source.clone();
        mixed[field] = captured(json!("1"))[field].clone();
        if mixed[field].is_null() {
            mixed[field] = json!("synthetic");
        }
        assert!(serde_json::from_value::<LabOrderedDefinition>(mixed).is_err());
    }
    for field in ["captured_at", "code", "name", "specimen_type"] {
        let mut mixed = captured(json!("1"));
        mixed[field] = Value::Null;
        assert!(serde_json::from_value::<LabOrderedDefinition>(mixed).is_err());
    }
}
