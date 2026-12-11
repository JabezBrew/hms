//! Reviewed panel identities/names and an optional test turnaround estimate.
use crate::laboratory_panel_membership::LaboratoryPanelMembershipPanel;
use crate::laboratory_test_definitions::{code_key, parse_version};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

fn text(value: &str, limit: usize) -> Result<String, &'static str> {
    if value.chars().any(char::is_control) {
        return Err("Invalid catalogue text.");
    }
    let value = value.trim();
    if value.is_empty() || value.chars().count() > limit {
        return Err("Invalid catalogue text.");
    }
    Ok(value.to_owned())
}

fn positive_or_unknown<'de, D: Deserializer<'de>>(d: D) -> Result<Option<i32>, D::Error> {
    let value = Option::<i32>::deserialize(d)?;
    if value.is_some_and(|hours| hours < 1) {
        return Err(serde::de::Error::custom(
            "Turnaround hours must be positive.",
        ));
    }
    Ok(value)
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateLaboratoryPanelDefinitionRequest {
    pub client_request_id: Uuid,
    pub code: String,
    pub name: String,
    pub is_active: bool,
    pub reason: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CorrectLaboratoryPanelDefinitionRequest {
    pub client_request_id: Uuid,
    pub expected_version: String,
    pub name: String,
    pub reason: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CorrectLaboratoryTestTurnaroundRequest {
    pub client_request_id: Uuid,
    pub expected_version: String,
    #[serde(deserialize_with = "positive_or_unknown")]
    #[schema(required = true, minimum = 1)]
    pub turnaround_hours: Option<i32>,
    pub reason: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum LaboratoryCatalogConfigurationInput {
    CreatePanel {
        input: CreateLaboratoryPanelDefinitionRequest,
    },
    CorrectPanelName {
        subject_id: Uuid,
        input: CorrectLaboratoryPanelDefinitionRequest,
    },
    CorrectTestTurnaround {
        subject_id: Uuid,
        input: CorrectLaboratoryTestTurnaroundRequest,
    },
}

impl LaboratoryCatalogConfigurationInput {
    pub fn client_request_id(&self) -> Uuid {
        match self {
            Self::CreatePanel { input } => input.client_request_id,
            Self::CorrectPanelName { input, .. } => input.client_request_id,
            Self::CorrectTestTurnaround { input, .. } => input.client_request_id,
        }
    }

    pub fn normalize(mut self) -> Result<Self, &'static str> {
        if self.client_request_id().is_nil() {
            return Err("Invalid request reference.");
        }
        match &mut self {
            Self::CreatePanel { input } => {
                input.code = code_key(&input.code);
                if input.code.is_empty()
                    || input.code.len() > 20
                    || !input.code.bytes().all(|byte| byte.is_ascii_graphic())
                {
                    return Err("Invalid panel code.");
                }
                input.name = text(&input.name, 255)?;
                input.reason = text(&input.reason, 1000)?;
            }
            Self::CorrectPanelName { input, subject_id } => {
                if subject_id.is_nil() {
                    return Err("Invalid panel reference.");
                }
                parse_version(&input.expected_version)?;
                input.name = text(&input.name, 255)?;
                input.reason = text(&input.reason, 1000)?;
            }
            Self::CorrectTestTurnaround { input, subject_id } => {
                if subject_id.is_nil() || input.turnaround_hours.is_some_and(|hours| hours < 1) {
                    return Err("Invalid turnaround hours or test reference.");
                }
                parse_version(&input.expected_version)?;
                input.reason = text(&input.reason, 1000)?;
            }
        }
        Ok(self)
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryTestTurnaround {
    pub id: Uuid,
    pub code: String,
    pub name: String,
    pub is_system_default: bool,
    pub is_facility_modified: bool,
    pub version: String,
    #[schema(required = true)]
    pub turnaround_hours: Option<i32>,
    pub catalog_changed_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum LaboratoryCatalogConfigurationState {
    Panel {
        definition: LaboratoryPanelMembershipPanel,
    },
    TestTurnaround {
        definition: LaboratoryTestTurnaround,
    },
}

impl LaboratoryCatalogConfigurationState {
    pub fn version(&self) -> &str {
        match self {
            Self::Panel { definition } => &definition.version,
            Self::TestTurnaround { definition } => &definition.version,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryCatalogConfigurationRevision {
    pub id: Uuid,
    pub subject_id: Uuid,
    pub before: Option<LaboratoryCatalogConfigurationState>,
    pub after: LaboratoryCatalogConfigurationState,
    pub changed: bool,
    pub recorded_at: DateTime<Utc>,
    pub recorded_by_user_id: Uuid,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryCatalogConfigurationCommandReceipt {
    pub client_request_id: Uuid,
    pub input_digest: String,
    pub reviewed_input: LaboratoryCatalogConfigurationInput,
    pub revision: LaboratoryCatalogConfigurationRevision,
}
