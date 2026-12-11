//! Governed scalar definitions, separate from availability and ordered observations.
use chrono::{DateTime, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

fn present<'de, D, T>(d: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(d).map(Some)
}
fn nullable<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}
fn required_nullable<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Option::<String>::deserialize(d)
}
fn required_option<'de, D, T>(d: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d)
}
pub fn parse_version(value: &str) -> Result<i64, &'static str> {
    if value.is_empty() || value.starts_with('0') || !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err("Invalid definition version.");
    }
    value
        .parse::<i64>()
        .ok()
        .filter(|v| *v > 0)
        .ok_or("Invalid definition version.")
}
fn version<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let value = String::deserialize(d)?;
    parse_version(&value).map_err(serde::de::Error::custom)?;
    Ok(value)
}
/// This same byte transform is implemented by laboratory_test_code_key in SQL.
pub fn code_key(value: &str) -> String {
    value.trim_matches(' ').to_ascii_uppercase()
}
fn text(value: &str, chars: usize, bytes: usize) -> Result<String, &'static str> {
    if value.chars().any(char::is_control) {
        return Err("Invalid definition text.");
    }
    let value = value.trim();
    if value.is_empty() || value.len() > bytes || value.chars().count() > chars {
        return Err("Invalid definition text.");
    }
    Ok(value.to_owned())
}
fn optional_text(
    value: Option<String>,
    chars: usize,
    bytes: usize,
) -> Result<Option<String>, &'static str> {
    match value {
        Some(value) if value.chars().any(char::is_control) => Err("Invalid definition text."),
        Some(value) if !value.trim().is_empty() => text(&value, chars, bytes).map(Some),
        _ => Ok(None),
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateLaboratoryTestDefinitionRequest {
    pub client_request_id: Uuid,
    pub code: String,
    pub name: String,
    #[serde(deserialize_with = "required_nullable")]
    #[schema(required = true)]
    pub category: Option<String>,
    pub specimen_type: String,
    #[serde(deserialize_with = "required_nullable")]
    #[schema(required = true)]
    pub result_unit: Option<String>,
    pub is_active: bool,
    pub reason: String,
}
impl CreateLaboratoryTestDefinitionRequest {
    pub fn normalize(mut self) -> Result<Self, &'static str> {
        if self.client_request_id.is_nil() {
            return Err("Invalid request reference.");
        }
        self.code = code_key(&self.code);
        if self.code.is_empty()
            || self.code.len() > 20
            || !self.code.bytes().all(|b| b.is_ascii_graphic())
        {
            return Err("Invalid test code.");
        }
        self.name = text(&self.name, 255, 1020)?;
        self.category = optional_text(self.category, 30, 120)?;
        self.specimen_type = text(&self.specimen_type, 50, 200)?;
        self.result_unit = optional_text(self.result_unit, 30, 120)?;
        self.reason = text(&self.reason, 1000, 4000)?;
        Ok(self)
    }
}
#[derive(Clone, Debug, Default, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryTestDefinitionChanges {
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(nullable = false)]
    pub name: Option<String>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>)]
    pub category: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(nullable = false)]
    pub specimen_type: Option<String>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>)]
    pub result_unit: Option<Option<String>>,
}
impl LaboratoryTestDefinitionChanges {
    fn normalize(mut self) -> Result<Self, &'static str> {
        if self.name.is_none()
            && self.category.is_none()
            && self.specimen_type.is_none()
            && self.result_unit.is_none()
        {
            return Err("Select a definition field.");
        }
        self.name = self.name.map(|v| text(&v, 255, 1020)).transpose()?;
        self.specimen_type = self.specimen_type.map(|v| text(&v, 50, 200)).transpose()?;
        self.category = self
            .category
            .map(|v| optional_text(v, 30, 120))
            .transpose()?;
        self.result_unit = self
            .result_unit
            .map(|v| optional_text(v, 30, 120))
            .transpose()?;
        Ok(self)
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CorrectLaboratoryTestDefinitionRequest {
    pub client_request_id: Uuid,
    #[serde(deserialize_with = "version")]
    #[schema(pattern = "^[1-9][0-9]*$", max_length = 19)]
    pub expected_version: String,
    pub changes: LaboratoryTestDefinitionChanges,
    pub reason: String,
}
impl CorrectLaboratoryTestDefinitionRequest {
    pub fn normalize(mut self) -> Result<Self, &'static str> {
        if self.client_request_id.is_nil() {
            return Err("Invalid request reference.");
        }
        parse_version(&self.expected_version)?;
        self.changes = self.changes.normalize()?;
        self.reason = text(&self.reason, 1000, 4000)?;
        Ok(self)
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryTestDefinition {
    pub id: Uuid,
    pub code: String,
    pub name: String,
    #[serde(deserialize_with = "required_nullable")]
    #[schema(required = true)]
    pub category: Option<String>,
    pub specimen_type: String,
    #[serde(deserialize_with = "required_nullable")]
    #[schema(required = true)]
    pub result_unit: Option<String>,
    pub is_active: bool,
    pub is_system_default: bool,
    pub is_facility_modified: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    #[serde(deserialize_with = "version")]
    pub version: String,
    #[serde(deserialize_with = "required_option")]
    #[schema(required = true)]
    pub catalog_changed_at: Option<DateTime<Utc>>,
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LaboratoryTestDefinitionAction {
    Create,
    Correct,
}
#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum LaboratoryTestDefinitionReviewedInput {
    Create {
        input: CreateLaboratoryTestDefinitionRequest,
    },
    Correct {
        subject_id: Uuid,
        input: CorrectLaboratoryTestDefinitionRequest,
    },
}
impl LaboratoryTestDefinitionReviewedInput {
    pub fn key(&self) -> Uuid {
        match self {
            Self::Create { input } => input.client_request_id,
            Self::Correct { input, .. } => input.client_request_id,
        }
    }
    pub fn action(&self) -> LaboratoryTestDefinitionAction {
        match self {
            Self::Create { .. } => LaboratoryTestDefinitionAction::Create,
            Self::Correct { .. } => LaboratoryTestDefinitionAction::Correct,
        }
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryTestDefinitionRevision {
    pub id: Uuid,
    pub command_id: Uuid,
    pub subject_id: Uuid,
    pub action: LaboratoryTestDefinitionAction,
    #[serde(deserialize_with = "required_option")]
    #[schema(required = true)]
    pub before: Option<LaboratoryTestDefinition>,
    pub after: LaboratoryTestDefinition,
    pub recorded_at: DateTime<Utc>,
    pub recorded_by_user_id: Uuid,
    pub changed: bool,
}
#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryTestDefinitionCommandReceipt {
    pub command_id: Uuid,
    pub client_request_id: Uuid,
    pub input_digest: String,
    pub reviewed_input: LaboratoryTestDefinitionReviewedInput,
    pub revision: LaboratoryTestDefinitionRevision,
}
#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryTestDefinitionHistoryItem {
    pub id: Uuid,
    pub command_id: Uuid,
    pub action: LaboratoryTestDefinitionAction,
    pub recorded_at: DateTime<Utc>,
    pub recorded_by_user_id: Uuid,
    #[serde(deserialize_with = "required_option")]
    #[schema(required = true)]
    pub before_version: Option<String>,
    pub after_version: String,
    pub changed: bool,
}
