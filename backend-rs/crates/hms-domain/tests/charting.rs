use std::collections::BTreeMap;

use hms_domain::charting::{
    evaluate_chart_values, trend_source, validate_chart_schema, ChartSchema, ChartValue,
};
use serde_json::json;

fn signed_difference_chart() -> ChartSchema {
    serde_json::from_value(json!({"title":"Synthetic chart","scope":"admission","fields":[
        {"key":"started","label":"Started","required":true,"rule":{"kind":"boolean"}},
        {"key":"first","label":"First","required":true,"rule":{"kind":"numeric","bounds":{"min":0,"max":500,"unit":"mL"}},"show_when":{"field":"started","test":{"operator":"is_truthy"}}},
        {"key":"second","label":"Second","required":true,"rule":{"kind":"numeric","bounds":{"min":0,"max":500,"unit":"mL"}},"show_when":{"field":"started","test":{"operator":"is_truthy"}}},
        {"key":"difference","label":"Difference","required":true,"rule":{"kind":"calculated","bounds":{"unit":"mL","critical_high":100,"inclusive_critical":true},"terms":[{"field":"first","subtract":false},{"field":"second","subtract":true}]},"show_when":{"field":"started","test":{"operator":"is_truthy"}}},
    ]})).unwrap()
}

#[test]
fn chart_preserves_hidden_values_boundary_and_calculates_reviewed_difference() {
    let schema = signed_difference_chart();
    validate_chart_schema(&schema).unwrap();
    let values = BTreeMap::from([
        ("started".into(), ChartValue::Boolean(true)),
        ("first".into(), ChartValue::Number(130.0)),
        ("second".into(), ChartValue::Number(30.0)),
    ]);
    let assessment = evaluate_chart_values(&schema, values.clone()).unwrap();
    assert_eq!(assessment.values["difference"], ChartValue::Number(100.0));
    assert_eq!(assessment.critical_fields, vec!["difference"]);
    assert_eq!(
        trend_source(&schema, "difference", None)
            .unwrap()
            .unit
            .as_deref(),
        Some("mL")
    );

    let mut spoofed = values.clone();
    spoofed.insert("difference".into(), ChartValue::Number(1.0));
    assert!(evaluate_chart_values(&schema, spoofed).is_err());
    let mut hidden = values;
    hidden.insert("started".into(), ChartValue::Boolean(false));
    assert!(evaluate_chart_values(&schema, hidden).is_err());
    assert!(evaluate_chart_values(
        &schema,
        BTreeMap::from([("started".into(), ChartValue::Boolean(false))])
    )
    .is_ok());
    assert!(evaluate_chart_values(
        &schema,
        BTreeMap::from([("started".into(), ChartValue::Boolean(true))])
    )
    .is_err());
}

#[test]
fn chart_rejects_circular_and_forward_dependencies_before_publication() {
    let mut schema = signed_difference_chart();
    schema.fields.swap(1, 3);
    assert!(validate_chart_schema(&schema).is_err());
    let mut schema = signed_difference_chart();
    schema.fields[0].show_when = schema.fields[1].show_when.clone();
    assert!(validate_chart_schema(&schema).is_err());
}

#[test]
fn chart_rejects_unknown_runnable_formulas_and_retains_paired_components() {
    let schema = json!({"title":"Synthetic BP","scope":"encounter","fields":[
        {"key":"pressure","label":"Pressure","required":true,"rule":{"kind":"paired","components":[
            {"key":"systolic","label":"Systolic","bounds":{"unit":"mmHg","critical_high":180}},
            {"key":"diastolic","label":"Diastolic","bounds":{"unit":"mmHg","critical_high":110}}
        ]}}
    ]});
    let published: ChartSchema = serde_json::from_value(schema.clone()).unwrap();
    validate_chart_schema(&published).unwrap();
    let values = BTreeMap::from([(
        "pressure".into(),
        ChartValue::Paired(BTreeMap::from([
            ("systolic".into(), 181.0),
            ("diastolic".into(), 100.0),
        ])),
    )]);
    assert_eq!(
        evaluate_chart_values(&published, values)
            .unwrap()
            .critical_fields,
        vec!["pressure"]
    );
    assert!(trend_source(&published, "pressure", None).is_none());
    assert!(trend_source(&published, "pressure", Some("unknown")).is_none());
    assert_eq!(
        trend_source(&published, "pressure", Some("systolic"))
            .unwrap()
            .unit
            .as_deref(),
        Some("mmHg")
    );

    let mut invalid = schema;
    invalid["fields"][0]["rule"] =
        json!({"kind":"calculated","bounds":{},"terms":[],"formula":"run"});
    assert!(serde_json::from_value::<ChartSchema>(invalid).is_err());
}
