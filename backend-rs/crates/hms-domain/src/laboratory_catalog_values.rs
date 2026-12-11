//! Facility-authored catalogue values. They do not drive billing or assessment.
use crate::laboratory_catalog::LabCatalogKind;
use crate::laboratory_test_definitions::parse_version;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::BTreeSet;
use utoipa::ToSchema;
use uuid::Uuid;

const MAX_PRICE_MINOR: i64 = 9_999_999_999;
pub const MAX_CATALOG_REFERENCE_RANGES: usize = 32;

fn nullable<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    value: D,
) -> Result<Option<T>, D::Error> {
    Option::<T>::deserialize(value)
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub enum LaboratoryCatalogCurrency {
    #[serde(rename = "GHS")]
    Ghs,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryCatalogListPrice {
    pub currency: LaboratoryCatalogCurrency,
    #[schema(minimum = 0, maximum = 9999999999_i64)]
    pub amount_minor: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryCatalogReferenceRange {
    pub label: String,
    #[serde(deserialize_with = "nullable")]
    #[schema(required = true)]
    pub lower: Option<String>,
    #[serde(deserialize_with = "nullable")]
    #[schema(required = true)]
    pub upper: Option<String>,
    pub unit: String,
    pub source_citation: String,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryCatalogValues {
    #[serde(deserialize_with = "nullable")]
    #[schema(required = true)]
    pub list_price: Option<LaboratoryCatalogListPrice>,
    pub reference_ranges: Vec<LaboratoryCatalogReferenceRange>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CorrectLaboratoryCatalogValuesRequest {
    pub client_request_id: Uuid,
    pub expected_version: String,
    pub values: LaboratoryCatalogValues,
    pub reason: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryCatalogValuesState {
    pub kind: LabCatalogKind,
    pub subject_id: Uuid,
    pub version: String,
    pub values: LaboratoryCatalogValues,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LaboratoryCatalogValuesReceipt {
    pub id: Uuid,
    pub client_request_id: Uuid,
    pub input_digest: String,
    pub reviewed_input: CorrectLaboratoryCatalogValuesRequest,
    pub before: LaboratoryCatalogValuesState,
    pub after: LaboratoryCatalogValuesState,
    pub changed: bool,
    pub recorded_at: DateTime<Utc>,
    pub recorded_by_user_id: Uuid,
}

impl CorrectLaboratoryCatalogValuesRequest {
    pub fn normalize(mut self, kind: LabCatalogKind) -> Result<Self, &'static str> {
        if self.client_request_id.is_nil() {
            return Err("Invalid request reference.");
        }
        parse_version(&self.expected_version)?;
        if self
            .values
            .list_price
            .as_ref()
            .is_some_and(|price| !(0..=MAX_PRICE_MINOR).contains(&price.amount_minor))
        {
            return Err("Invalid catalogue price.");
        }
        let ranges = &mut self.values.reference_ranges;
        if ranges.len() > MAX_CATALOG_REFERENCE_RANGES
            || kind == LabCatalogKind::Panel && !ranges.is_empty()
        {
            return Err("Invalid configured ranges.");
        }
        let mut labels = BTreeSet::new();
        for range in ranges {
            range.label = text(&range.label, 120)?;
            range.unit = text(&range.unit, 30)?;
            range.source_citation = text(&range.source_citation, 500)?;
            if !labels.insert(range.label.clone()) {
                return Err("Reference range labels must be distinct.");
            }
            let lower = range.lower.as_deref().map(exact_threshold).transpose()?;
            let upper = range.upper.as_deref().map(exact_threshold).transpose()?;
            if lower.is_none() && upper.is_none()
                || lower.zip(upper).is_some_and(|(low, high)| low > high)
            {
                return Err("Review the range thresholds.");
            }
        }
        self.reason = text(&self.reason, 1000)?;
        Ok(self)
    }
}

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

// Scale exact decimal text to four places only for comparison. Preserve the
// entered spelling and precision in the stored value and immutable original.
fn exact_threshold(value: &str) -> Result<i64, &'static str> {
    let magnitude = value.strip_prefix('-').unwrap_or(value);
    let (whole, fraction) = magnitude.split_once('.').unwrap_or((magnitude, ""));
    let valid_digits = |part: &str| part.bytes().all(|byte| byte.is_ascii_digit());
    if whole.is_empty()
        || whole.len() > 6
        || whole.len() > 1 && whole.starts_with('0')
        || !valid_digits(whole)
        || value.contains('.') && fraction.is_empty()
        || fraction.len() > 4
        || !valid_digits(fraction)
    {
        return Err("Invalid exact threshold.");
    }
    let whole = whole
        .parse::<i64>()
        .map_err(|_| "Invalid exact threshold.")?;
    let decimals = fraction.parse::<i64>().unwrap_or(0) * 10_i64.pow((4 - fraction.len()) as u32);
    let value_scaled = whole * 10000 + decimals;
    Ok(if value.starts_with('-') {
        -value_scaled
    } else {
        value_scaled
    })
}
