use chrono::{DateTime, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, Serialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct BillingCategoryQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    pub search: Option<String>,
    pub active: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct BillingServiceCategory {
    pub id: Uuid,
    pub name: String,
    pub description: Option<String>,
    pub active: bool,
    pub version: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct BillingServiceMetadata {
    pub id: Uuid,
    pub code: String,
    // Preserve a historical raw value even where it predates the current enum.
    pub service_kind: String,
    pub name: String,
    pub description: Option<String>,
    pub category_id: Option<Uuid>,
    pub active: bool,
    pub version: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum BillingCatalogCategorySelection {
    Retain,
    Clear,
    Assign { id: Uuid, expected_version: i32 },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum BillingCatalogChange {
    CreateCategory {
        name: String,
        #[serde(deserialize_with = "required_nullable")]
        #[schema(required = true)]
        description: Option<String>,
    },
    EditCategory {
        id: Uuid,
        expected_version: i32,
        name: String,
        #[serde(deserialize_with = "required_nullable")]
        #[schema(required = true)]
        description: Option<String>,
    },
    SetCategoryAvailability {
        id: Uuid,
        expected_version: i32,
        active: bool,
    },
    CorrectService {
        id: Uuid,
        expected_version: i32,
        name: String,
        #[serde(deserialize_with = "required_nullable")]
        #[schema(required = true)]
        description: Option<String>,
        category: BillingCatalogCategorySelection,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct BillingCatalogChangeRequest {
    pub client_request_id: Uuid,
    pub change: BillingCatalogChange,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BillingCatalogChangeResult {
    Category { category: BillingServiceCategory },
    Service { service: BillingServiceMetadata },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct BillingCatalogChangeReceipt {
    pub recorded_by_user_id: Uuid,
    pub reviewed_input: BillingCatalogChangeRequest,
    pub result: BillingCatalogChangeResult,
    pub changed: bool,
    pub recorded_at: DateTime<Utc>,
}

fn required_nullable<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer)
}
