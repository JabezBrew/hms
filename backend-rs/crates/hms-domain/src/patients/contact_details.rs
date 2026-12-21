use serde::{Deserialize, Deserializer, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Exact demographic contact projection. No registry or Chronicle response embeds it.
#[derive(Clone, Deserialize, Serialize, ToSchema)]
pub struct PatientContactDetails {
    pub patient_id: Uuid,
    #[schema(required = true)]
    pub version: Option<Uuid>,
    #[schema(required = true, max_length = 254)]
    pub email: Option<String>,
    #[schema(required = true, max_length = 64)]
    pub phone_number: Option<String>,
    #[schema(required = true, max_length = 200)]
    pub address_line1: Option<String>,
    #[schema(required = true, max_length = 200)]
    pub address_line2: Option<String>,
    #[schema(required = true, max_length = 100)]
    pub city: Option<String>,
    #[schema(required = true, max_length = 100)]
    pub state: Option<String>,
    #[schema(required = true, max_length = 32)]
    pub postal_code: Option<String>,
    #[schema(required = true, max_length = 100)]
    pub country: Option<String>,
    #[schema(required = true, max_length = 100)]
    pub emergency_contact_name: Option<String>,
    #[schema(required = true, max_length = 64)]
    pub emergency_contact_phone: Option<String>,
    #[schema(required = true, max_length = 100)]
    pub emergency_contact_relationship: Option<String>,
}

/// Omit a field to retain it, or supply null to clear it.
#[derive(Clone, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdatePatientContactDetailsRequest {
    #[serde(deserialize_with = "required_version")]
    #[schema(required = true)]
    pub expected_version: Option<Uuid>,
    #[serde(
        default,
        deserialize_with = "patch_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>, max_length = 254)]
    pub email: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "patch_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>, max_length = 64)]
    pub phone_number: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "patch_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>, max_length = 200)]
    pub address_line1: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "patch_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>, max_length = 200)]
    pub address_line2: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "patch_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>, max_length = 100)]
    pub city: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "patch_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>, max_length = 100)]
    pub state: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "patch_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>, max_length = 32)]
    pub postal_code: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "patch_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>, max_length = 100)]
    pub country: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "patch_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>, max_length = 100)]
    pub emergency_contact_name: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "patch_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>, max_length = 64)]
    pub emergency_contact_phone: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "patch_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>, max_length = 100)]
    pub emergency_contact_relationship: Option<Option<String>>,
}

fn required_version<'de, D: Deserializer<'de>>(value: D) -> Result<Option<Uuid>, D::Error> {
    Option::deserialize(value)
}

fn patch_value<'de, D: Deserializer<'de>>(value: D) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(value).map(Some)
}

pub struct PatientContactValidationError {
    pub field: &'static str,
    pub message: &'static str,
}

impl UpdatePatientContactDetailsRequest {
    pub fn normalize(mut self) -> Result<Self, PatientContactValidationError> {
        normalize(&mut self.email, "email", 254)?;
        normalize(&mut self.phone_number, "phone_number", 64)?;
        normalize(&mut self.address_line1, "address_line1", 200)?;
        normalize(&mut self.address_line2, "address_line2", 200)?;
        normalize(&mut self.city, "city", 100)?;
        normalize(&mut self.state, "state", 100)?;
        normalize(&mut self.postal_code, "postal_code", 32)?;
        normalize(&mut self.country, "country", 100)?;
        normalize(
            &mut self.emergency_contact_name,
            "emergency_contact_name",
            100,
        )?;
        normalize(
            &mut self.emergency_contact_phone,
            "emergency_contact_phone",
            64,
        )?;
        normalize(
            &mut self.emergency_contact_relationship,
            "emergency_contact_relationship",
            100,
        )?;
        // Only check supplied values. A clear or an omitted legacy number is valid.
        for (field, change) in [
            ("phone_number", &self.phone_number),
            ("emergency_contact_phone", &self.emergency_contact_phone),
        ] {
            if let Some(Some(number)) = change {
                if !number.bytes().any(|byte| byte.is_ascii_digit()) {
                    return Err(PatientContactValidationError {
                        field,
                        message: "Enter a phone number containing digits or clear the field.",
                    });
                }
            }
        }
        if self
            .email
            .as_ref()
            .and_then(Option::as_deref)
            .is_some_and(|email| !valid_email(email))
        {
            return Err(PatientContactValidationError {
                field: "email",
                message: "Enter a valid email address.",
            });
        }
        Ok(self)
    }

    /// Merge against the row retained by the transaction. Only actual changes are audited.
    pub fn apply(self, target: &mut PatientContactDetails) -> Vec<&'static str> {
        let mut changed = Vec::new();
        apply(&mut target.email, self.email, "email", &mut changed);
        apply(
            &mut target.phone_number,
            self.phone_number,
            "phone_number",
            &mut changed,
        );
        apply(
            &mut target.address_line1,
            self.address_line1,
            "address_line1",
            &mut changed,
        );
        apply(
            &mut target.address_line2,
            self.address_line2,
            "address_line2",
            &mut changed,
        );
        apply(&mut target.city, self.city, "city", &mut changed);
        apply(&mut target.state, self.state, "state", &mut changed);
        apply(
            &mut target.postal_code,
            self.postal_code,
            "postal_code",
            &mut changed,
        );
        apply(&mut target.country, self.country, "country", &mut changed);
        apply(
            &mut target.emergency_contact_name,
            self.emergency_contact_name,
            "emergency_contact_name",
            &mut changed,
        );
        apply(
            &mut target.emergency_contact_phone,
            self.emergency_contact_phone,
            "emergency_contact_phone",
            &mut changed,
        );
        apply(
            &mut target.emergency_contact_relationship,
            self.emergency_contact_relationship,
            "emergency_contact_relationship",
            &mut changed,
        );
        changed
    }
}

fn apply(
    current: &mut Option<String>,
    change: Option<Option<String>>,
    field: &'static str,
    changed: &mut Vec<&'static str>,
) {
    if let Some(value) = change {
        if *current != value {
            *current = value;
            changed.push(field);
        }
    }
}

fn normalize(
    change: &mut Option<Option<String>>,
    field: &'static str,
    max_chars: usize,
) -> Result<(), PatientContactValidationError> {
    if let Some(Some(value)) = change {
        if value.chars().any(char::is_control) || value.trim().chars().count() > max_chars {
            return Err(PatientContactValidationError {
                field,
                message: "Enter text within the field limit, without control characters.",
            });
        }
        let trimmed = value.trim();
        let normalized = (!trimmed.is_empty()).then(|| trimmed.to_owned());
        *change = Some(normalized);
    }
    Ok(())
}

fn valid_email(value: &str) -> bool {
    let Some((local, domain)) = value.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && !domain.is_empty()
        && !domain.contains('@')
        && !value.chars().any(char::is_whitespace)
}
