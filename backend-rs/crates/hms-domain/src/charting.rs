//! Immutable monitoring definitions pin how existing observations are interpreted.

pub mod monitoring;
pub mod observation_wire;
use std::collections::{BTreeMap, HashSet};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

const MAX_FIELDS: usize = 40;
const MAX_TEXT: usize = 2_000;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ChartScope {
    Patient,
    Encounter,
    Admission,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ChartSchema {
    pub title: String,
    pub scope: ChartScope,
    pub fields: Vec<ChartField>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ChartField {
    pub key: String,
    pub label: String,
    pub required: bool,
    pub rule: ChartFieldRule,
    pub show_when: Option<ChartCondition>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ChartFieldRule {
    Numeric {
        bounds: ChartNumericBounds,
    },
    Scale {
        bounds: ChartNumericBounds,
        step: u16,
    },
    Select {
        options: Vec<ChartOption>,
    },
    MultiSelect {
        options: Vec<ChartOption>,
    },
    Text {
        max_length: u16,
    },
    TextArea {
        max_length: u16,
    },
    Boolean,
    Time,
    Paired {
        components: Vec<ChartNumericComponent>,
    },
    BodyMap,
    Calculated {
        terms: Vec<ChartCalculationTerm>,
        bounds: ChartNumericBounds,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ChartOption {
    pub value: String,
    pub label: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ChartNumericComponent {
    pub key: String,
    pub label: String,
    pub bounds: ChartNumericBounds,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ChartNumericBounds {
    pub unit: Option<String>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub critical_low: Option<f64>,
    pub critical_high: Option<f64>,
    #[serde(default)]
    pub inclusive_critical: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ChartCalculationTerm {
    pub field: String,
    pub subtract: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ChartCondition {
    pub field: String,
    pub test: ChartConditionTest,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(tag = "operator", rename_all = "snake_case", deny_unknown_fields)]
pub enum ChartConditionTest {
    Equals { value: ChartValue },
    NotEquals { value: ChartValue },
    GreaterThan { value: f64 },
    LessThan { value: f64 },
    InList { values: Vec<ChartValue> },
    IsTruthy,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(
    tag = "kind",
    content = "value",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum ChartValue {
    Number(f64),
    Text(String),
    Choices(Vec<String>),
    Boolean(bool),
    Paired(BTreeMap<String, f64>),
    BodyMap(ChartBodyLocation),
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ChartBodyLocation {
    pub surface: ChartBodySurface,
    pub side: ChartBodySide,
    pub region: ChartBodyRegion,
    pub marker_label: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ChartBodySurface {
    Front,
    Back,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ChartBodySide {
    Left,
    Center,
    Right,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ChartBodyRegion {
    Head,
    Neck,
    Shoulder,
    Chest,
    Abdomen,
    Pelvis,
    UpperArm,
    Forearm,
    Hand,
    UpperBack,
    LowerBack,
    Hip,
    Thigh,
    Knee,
    Calf,
    Foot,
}

/// The array order is also the evaluation order. All dependencies must precede
/// their dependent, preventing cyclic conditions or formulas by construction.
pub fn validate_chart_schema(schema: &ChartSchema) -> Result<(), &'static str> {
    if !text(&schema.title, 100) || schema.fields.is_empty() || schema.fields.len() > MAX_FIELDS {
        return Err("A chart needs a title and one to forty fields.");
    }
    let mut earlier = BTreeMap::<&str, &ChartFieldRule>::new();
    for field in &schema.fields {
        if !key(&field.key) || !text(&field.label, 100) || earlier.contains_key(field.key.as_str())
        {
            return Err("Use unique field keys and nonempty labels.");
        }
        if !valid_rule(&field.rule, &earlier) {
            return Err(
                "A field has invalid settings or depends on an incompatible earlier field.",
            );
        }
        if let Some(condition) = &field.show_when {
            let Some(rule) = earlier.get(condition.field.as_str()) else {
                return Err("A display condition must reference an earlier field.");
            };
            if !valid_condition(&condition.test, rule) {
                return Err("A display condition has an incompatible value.");
            }
        }
        earlier.insert(&field.key, &field.rule);
    }
    Ok(())
}

pub struct EvaluatedChartValues {
    pub values: BTreeMap<String, ChartValue>,
    pub critical_fields: Vec<String>,
}

pub fn evaluate_chart_values(
    schema: &ChartSchema,
    mut submitted: BTreeMap<String, ChartValue>,
) -> Result<EvaluatedChartValues, &'static str> {
    if submitted.len() > MAX_FIELDS {
        return Err("Too many observation fields.");
    }
    let mut values = BTreeMap::new();
    let mut critical_fields = Vec::new();
    let mut observed = false;
    for field in &schema.fields {
        let input = submitted.remove(&field.key);
        let visible = field.show_when.as_ref().is_none_or(|condition| {
            values
                .get(&condition.field)
                .is_some_and(|value| matches_condition(value, &condition.test))
        });
        if !visible {
            if input.is_some() {
                return Err("An observation supplied a hidden field.");
            }
            continue;
        }
        let value = match &field.rule {
            ChartFieldRule::Calculated { terms, .. } => {
                if input.is_some() {
                    return Err("Calculated values are computed from their source fields.");
                }
                calculate(terms, &values).map(ChartValue::Number)
            }
            _ => {
                observed |= input.is_some();
                input
            }
        };
        let Some(value) = value else {
            if field.required {
                return Err("A required observation is missing.");
            }
            continue;
        };
        if !valid_value(&value, &field.rule) {
            return Err("An observation value does not match its published chart field.");
        }
        if is_critical(&value, &field.rule) {
            critical_fields.push(field.key.clone());
        }
        values.insert(field.key.clone(), value);
    }
    if !submitted.is_empty() || !observed {
        return Err("An observation must contain only fields from its chart and at least one measured value.");
    }
    Ok(EvaluatedChartValues {
        values,
        critical_fields,
    })
}

fn text(value: &str, max: usize) -> bool {
    !value.trim().is_empty() && value.chars().count() <= max && !value.contains('\0')
}

fn key(value: &str) -> bool {
    value.len() <= 50
        && value.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && value
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
}

fn numeric_rule(rule: &ChartFieldRule) -> bool {
    matches!(
        rule,
        ChartFieldRule::Numeric { .. }
            | ChartFieldRule::Scale { .. }
            | ChartFieldRule::Calculated { .. }
    )
}

fn valid_rule(rule: &ChartFieldRule, earlier: &BTreeMap<&str, &ChartFieldRule>) -> bool {
    match rule {
        ChartFieldRule::Numeric { bounds } => bounds.valid(),
        ChartFieldRule::Scale { bounds, step } => {
            bounds.valid()
                && *step > 0
                && [bounds.min, bounds.max]
                    .into_iter()
                    .all(|v| v.is_some_and(|n| n.fract() == 0.0))
        }
        ChartFieldRule::Select { options } | ChartFieldRule::MultiSelect { options } => {
            let mut keys = HashSet::new();
            (1..=40).contains(&options.len())
                && options.iter().all(|option| {
                    text(&option.value, 64)
                        && text(&option.label, 100)
                        && keys.insert(&option.value)
                })
        }
        ChartFieldRule::Text { max_length } | ChartFieldRule::TextArea { max_length } => {
            (1..=MAX_TEXT).contains(&usize::from(*max_length))
        }
        ChartFieldRule::Paired { components } => {
            let mut keys = HashSet::new();
            (2..=4).contains(&components.len())
                && components.iter().all(|part| {
                    key(&part.key)
                        && text(&part.label, 100)
                        && part.bounds.valid()
                        && keys.insert(&part.key)
                })
        }
        ChartFieldRule::Calculated { bounds, terms } => {
            bounds.valid()
                && (1..=MAX_FIELDS).contains(&terms.len())
                && terms.iter().all(|term| {
                    earlier
                        .get(term.field.as_str())
                        .is_some_and(|rule| numeric_rule(rule))
                })
        }
        ChartFieldRule::Boolean | ChartFieldRule::Time | ChartFieldRule::BodyMap => true,
    }
}

impl ChartNumericBounds {
    fn valid(&self) -> bool {
        self.unit.as_deref().is_none_or(|unit| text(unit, 24))
            && [self.min, self.max, self.critical_low, self.critical_high]
                .into_iter()
                .flatten()
                .all(f64::is_finite)
            && self.min.zip(self.max).is_none_or(|(min, max)| min < max)
            && self
                .critical_low
                .zip(self.critical_high)
                .is_none_or(|(low, high)| low < high)
            && [self.critical_low, self.critical_high]
                .into_iter()
                .flatten()
                .all(|value| self.contains(value))
    }

    fn contains(&self, value: f64) -> bool {
        value.is_finite()
            && self.min.is_none_or(|min| value >= min)
            && self.max.is_none_or(|max| value <= max)
    }

    fn critical(&self, value: f64) -> bool {
        self.critical_low
            .is_some_and(|low| value < low || (self.inclusive_critical && value == low))
            || self
                .critical_high
                .is_some_and(|high| value > high || (self.inclusive_critical && value == high))
    }
}

fn valid_value(value: &ChartValue, rule: &ChartFieldRule) -> bool {
    match (value, rule) {
        (
            ChartValue::Number(value),
            ChartFieldRule::Numeric { bounds } | ChartFieldRule::Calculated { bounds, .. },
        ) => bounds.contains(*value),
        (ChartValue::Number(value), ChartFieldRule::Scale { bounds, step }) => {
            bounds.contains(*value)
                && bounds
                    .min
                    .is_some_and(|start| (*value - start) % f64::from(*step) == 0.0)
        }
        (
            ChartValue::Text(value),
            ChartFieldRule::Text { max_length } | ChartFieldRule::TextArea { max_length },
        ) => text(value, usize::from(*max_length)),
        (ChartValue::Text(value), ChartFieldRule::Select { options }) => {
            options.iter().any(|option| &option.value == value)
        }
        (ChartValue::Choices(values), ChartFieldRule::MultiSelect { options }) => {
            let mut seen = HashSet::new();
            !values.is_empty()
                && values.len() <= options.len()
                && values.iter().all(|value| {
                    seen.insert(value) && options.iter().any(|option| &option.value == value)
                })
        }
        (ChartValue::Paired(values), ChartFieldRule::Paired { components }) => {
            values.len() == components.len()
                && components.iter().all(|part| {
                    values
                        .get(&part.key)
                        .is_some_and(|value| part.bounds.contains(*value))
                })
        }
        (ChartValue::Boolean(_), ChartFieldRule::Boolean) => true,
        (ChartValue::Text(value), ChartFieldRule::Time) => {
            value.len() == 5 && chrono::NaiveTime::parse_from_str(value, "%H:%M").is_ok()
        }
        (ChartValue::BodyMap(value), ChartFieldRule::BodyMap) => value
            .marker_label
            .as_deref()
            .is_none_or(|value| text(value, 100)),
        _ => false,
    }
}

fn is_critical(value: &ChartValue, rule: &ChartFieldRule) -> bool {
    match (value, rule) {
        (
            ChartValue::Number(value),
            ChartFieldRule::Numeric { bounds }
            | ChartFieldRule::Scale { bounds, .. }
            | ChartFieldRule::Calculated { bounds, .. },
        ) => bounds.critical(*value),
        (ChartValue::Paired(values), ChartFieldRule::Paired { components }) => {
            components.iter().any(|part| {
                values
                    .get(&part.key)
                    .is_some_and(|value| part.bounds.critical(*value))
            })
        }
        _ => false,
    }
}

fn valid_condition(test: &ChartConditionTest, rule: &ChartFieldRule) -> bool {
    match test {
        ChartConditionTest::Equals { value } | ChartConditionTest::NotEquals { value } => {
            valid_value(value, rule)
        }
        ChartConditionTest::GreaterThan { value } | ChartConditionTest::LessThan { value } => {
            numeric_rule(rule) && value.is_finite()
        }
        ChartConditionTest::InList { values } => {
            (1..=20).contains(&values.len()) && values.iter().all(|value| valid_value(value, rule))
        }
        ChartConditionTest::IsTruthy => matches!(rule, ChartFieldRule::Boolean),
    }
}

fn matches_condition(value: &ChartValue, test: &ChartConditionTest) -> bool {
    match test {
        ChartConditionTest::Equals { value: expected } => value == expected,
        ChartConditionTest::NotEquals { value: expected } => value != expected,
        ChartConditionTest::GreaterThan { value: expected } => {
            matches!(value, ChartValue::Number(value) if value > expected)
        }
        ChartConditionTest::LessThan { value: expected } => {
            matches!(value, ChartValue::Number(value) if value < expected)
        }
        ChartConditionTest::InList { values } => values.contains(value),
        ChartConditionTest::IsTruthy => matches!(value, ChartValue::Boolean(true)),
    }
}

fn calculate(terms: &[ChartCalculationTerm], values: &BTreeMap<String, ChartValue>) -> Option<f64> {
    terms.iter().try_fold(0.0, |sum, term| {
        let ChartValue::Number(value) = values.get(&term.field)? else {
            return None;
        };
        Some(if term.subtract {
            sum - value
        } else {
            sum + value
        })
    })
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct PublishedChartTemplate {
    pub id: Uuid,
    pub version: i32,
    pub active: bool,
    pub schema: ChartSchema,
    pub published_at: DateTime<Utc>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ChartAssignmentStatus {
    Active,
    Paused,
    Completed,
    Discontinued,
}

impl ChartAssignmentStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Paused => "paused",
            Self::Completed => "completed",
            Self::Discontinued => "discontinued",
        }
    }

    pub fn allows(self, next: Self) -> bool {
        matches!(
            (self, next),
            (
                Self::Active,
                Self::Paused | Self::Completed | Self::Discontinued
            ) | (
                Self::Paused,
                Self::Active | Self::Completed | Self::Discontinued
            )
        )
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AssignChart {
    /// Zero means as needed. Omitted on legacy commands and unchanged transitions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub interval_minutes: Option<i32>,
    #[serde(rename = "client_request_id")]
    pub id: Uuid,
    pub template_id: Uuid,
    pub template_version: i32,
    pub encounter_id: Option<Uuid>,
    pub admission_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ChangeChartAssignment {
    /// Zero means as needed. Omitted on legacy commands and unchanged transitions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub interval_minutes: Option<i32>,
    pub client_request_id: Uuid,
    pub expected_version: i32,
    pub status: ChartAssignmentStatus,
    /// Optional narrative for a discontinued assignment.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(min_length = 1, max_length = 1000)]
    pub discontinuation_reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ChartDiscontinuation {
    /// Present only when a reason was recorded with the original transition.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub changed_by: Uuid,
    pub changed_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ChartAssignment {
    /// Zero means as needed. Omitted on legacy commands and unchanged transitions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub interval_minutes: Option<i32>,
    pub id: Uuid,
    pub patient_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub admission_id: Option<Uuid>,
    pub template: PublishedChartTemplate,
    pub status: ChartAssignmentStatus,
    pub version: i32,
    pub created_at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub discontinuation: Option<ChartDiscontinuation>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ChartAssignmentChoice {
    pub last_measured_at: Option<DateTime<Utc>>,
    /// Zero means as needed. Omitted on legacy commands and unchanged transitions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub interval_minutes: Option<i32>,
    pub id: Uuid,
    pub template_id: Uuid,
    pub template_version: i32,
    pub title: String,
    pub status: ChartAssignmentStatus,
    pub version: i32,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, IntoParams, ToSchema)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct ChartAssignmentsQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub encounter_id: Option<Uuid>,
    pub admission_id: Option<Uuid>,
    pub all_history: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RecordChartObservation {
    #[serde(rename = "client_request_id")]
    pub id: Uuid,
    pub assignment_version: i32,
    pub measured_at: DateTime<Utc>,
    pub values: BTreeMap<String, ChartValue>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ChartObservation {
    pub id: Uuid,
    pub assignment_id: Uuid,
    pub measured_at: DateTime<Utc>,
    pub values: BTreeMap<String, ChartValue>,
    pub critical_fields: Vec<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ChartCommandKind {
    Assignment,
    Transition,
    Observation,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChartCommandEvidence {
    Assignment {
        reviewed_input: AssignChart,
        result: ChartAssignment,
    },
    Transition {
        reviewed_input: ChangeChartAssignment,
        result: ChartAssignment,
    },
    Observation {
        reviewed_input: RecordChartObservation,
        result: ChartObservation,
        template: PublishedChartTemplate,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ChartCommandReceipt {
    pub client_request_id: Uuid,
    pub patient_id: Uuid,
    pub assignment_id: Uuid,
    pub actor_user_id: Uuid,
    pub recorded_at: DateTime<Utc>,
    pub command: ChartCommandEvidence,
}

#[derive(Clone, Debug, Deserialize, IntoParams, ToSchema)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct ChartTrendQuery {
    pub field: String,
    pub component: Option<String>,
    pub start: DateTime<Utc>,
    pub before: DateTime<Utc>,
    pub cursor: Option<String>,
    pub limit: Option<u8>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ChartTrendPoint {
    pub id: Uuid,
    pub measured_at: DateTime<Utc>,
    pub value: f64,
    pub unit: Option<String>,
}

pub fn trend_source<'a>(
    schema: &'a ChartSchema,
    field: &str,
    component: Option<&str>,
) -> Option<&'a ChartNumericBounds> {
    let source = schema
        .fields
        .iter()
        .find(|candidate| candidate.key == field)?;
    match (&source.rule, component) {
        (
            ChartFieldRule::Numeric { bounds }
            | ChartFieldRule::Scale { bounds, .. }
            | ChartFieldRule::Calculated { bounds, .. },
            None,
        ) => Some(bounds),
        (ChartFieldRule::Paired { components }, Some(key)) => components
            .iter()
            .find(|component| component.key == key)
            .map(|component| &component.bounds),
        _ => None,
    }
}
