//! Stable codes are never recycled. Stored definitions remain immutable for historical reads.
use super::*;
use serde_json::{json, Value};

const BASE: u128 = 0x7932be1a_7c8a_4c07_847a_7ed5a3110000;
pub fn code(id: Uuid) -> Option<u8> {
    match id.as_u128().checked_sub(BASE)? {
        n @ (1..=14 | 257..=270) => Some(n as u8),
        _ => None,
    }
}

pub fn native(id: Uuid) -> bool {
    matches!(code(id), Some(1..=6))
}

fn number(key: &str, label: &str, unit: &str) -> Value {
    json!({"key":key,"label":label,"required":true,"rule":{"kind":"numeric","bounds":{"unit":unit,"min":0}}})
}
fn text_field(key: &str, label: &str, required: bool) -> Value {
    json!({"key":key,"label":label,"required":required,"rule":{"kind":"text","max_length":200}})
}
fn select(key: &str, label: &str, choices: &[&str]) -> Value {
    let options: Vec<_> = choices
        .iter()
        .map(|v| json!({"value":v,"label":v}))
        .collect();
    json!({"key":key,"label":label,"required":true,"rule":{"kind":"select","options":options}})
}

pub fn definition(id: Uuid) -> Option<ChartSchema> {
    let scope = if id.as_u128() & 256 == 0 {
        ChartScope::Admission
    } else {
        ChartScope::Encounter
    };
    let (title, mut fields) = match code(id)? {
        // These assignments schedule review only. They never own a second observation.
        1 => ("Vital signs", vec![]),
        2 => ("Pain assessment", vec![]),
        3 => ("Blood glucose", vec![]),
        4 => ("Oxygen therapy", vec![]),
        5 => ("Weight", vec![]),
        6 if scope == ChartScope::Admission => ("Fluid balance", vec![]),
        7 => (
            "Wound care",
            vec![
                json!({"key":"site","label":"Wound site","required":true,"rule":{"kind":"body_map"}}),
                text_field("appearance", "Wound appearance", true),
                text_field("dressing", "Dressing and care", false),
            ],
        ),
        8 => (
            "Neurological observations",
            vec![
                select("eyes", "Eye opening", &["4", "3", "2", "1", "Not testable"]),
                select(
                    "verbal",
                    "Verbal response",
                    &["5", "4", "3", "2", "1", "Not testable"],
                ),
                select(
                    "motor",
                    "Motor response",
                    &["6", "5", "4", "3", "2", "1", "Not testable"],
                ),
                text_field("pupils", "Pupil assessment", false),
            ],
        ),
        9 => (
            "Drain review",
            vec![
                text_field("site", "Drain and site", true),
                text_field("appearance", "Appearance and patency", true),
            ],
        ),
        10 => (
            "Bowel chart",
            vec![
                select(
                    "consistency",
                    "Consistency",
                    &["Hard", "Formed", "Loose", "Watery"],
                ),
                select("amount", "Amount", &["Small", "Medium", "Large"]),
            ],
        ),
        11 => (
            "Feeding",
            vec![
                select("route", "Route", &["Oral", "Tube", "Other"]),
                text_field("tolerance", "Tolerance", true),
            ],
        ),
        12 => (
            "Seizure record",
            vec![
                number("duration", "Duration", "seconds"),
                text_field("features", "Observed features", true),
                text_field("recovery", "Recovery", false),
            ],
        ),
        13 => (
            "Pressure area care",
            vec![
                text_field("site", "Site", true),
                text_field("skin", "Skin condition", true),
                text_field("position", "Position after care", true),
            ],
        ),
        14 => (
            "Postoperative checks",
            vec![
                text_field("recovery", "Recovery and consciousness", true),
                text_field("site", "Operative site", true),
                text_field("concerns", "Concerns and actions", false),
            ],
        ),
        _ => return None,
    };
    if !fields.is_empty() {
        fields.push(json!({"key":"notes","label":"Notes","required":false,"rule":{"kind":"text_area","max_length":1000}}));
    }
    let fields = serde_json::from_value(Value::Array(fields)).ok()?;
    Some(ChartSchema {
        title: title.into(),
        scope,
        fields,
    })
}

#[test]
fn monitoring_codes_pin_scope_and_validate_fields() {
    for n in 1..=14 {
        for offset in [0, 256] {
            let id = Uuid::from_u128(BASE + n + offset);
            if n == 6 && offset == 256 {
                assert!(definition(id).is_none());
                continue;
            }
            let schema = definition(id).unwrap();
            assert_eq!(schema.scope == ChartScope::Admission, offset == 0);
            if native(id) {
                assert!(schema.fields.is_empty())
            } else {
                validate_chart_schema(&schema).unwrap()
            }
        }
    }
    assert!(definition(Uuid::nil()).is_none());
}
