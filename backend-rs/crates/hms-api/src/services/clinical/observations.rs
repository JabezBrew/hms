use super::{validation_error, ApiError};
use hms_domain::clinical::{ChartEntryType::*, ObservationReading};

/// Ward requests supply their core measurements through the nursing DTO.
/// Optional observations share the same vocabulary on every write path.
pub(crate) fn validate(readings: &[ObservationReading], ward: bool) -> Result<(), ApiError> {
    let invalid = || {
        validation_error(
            "readings",
            "Check observation values, units and oxygen support.",
        )
    };
    if readings.len() > if ward { 7 } else { 12 } {
        return Err(invalid());
    }
    let mut seen = Vec::with_capacity(readings.len());
    for reading in readings {
        let kind = reading.entry_type;
        if seen.contains(&kind) {
            return Err(validation_error(
                "readings",
                "Record each measurement type only once per round.",
            ));
        }
        seen.push(kind);
        let value = reading.value.as_str();
        let unit = reading.unit.as_deref();
        let decimal = || {
            value.len() <= 12
                && value.bytes().all(|v| v.is_ascii_digit() || v == b'.')
                && value.parse::<f64>().is_ok_and(|v| v.is_finite() && v > 0.0)
        };
        let score = |max| {
            value
                .parse::<u8>()
                .is_ok_and(|v| v <= max && v.to_string() == value)
        };
        let valid = match kind {
            Height => unit == Some("cm") && decimal(),
            Weight if ward => unit == Some("kg") && decimal(),
            PainScore => unit == Some("/10") && score(10),
            News2 => unit.is_none() && score(20),
            BloodGlucose => matches!(unit, Some("mmol/L" | "mg/dL")) && decimal(),
            OxygenSupport => {
                unit.is_none()
                    && matches!(
                        value,
                        "Room air"
                            | "Nasal cannula"
                            | "Face mask"
                            | "Non-rebreather mask"
                            | "High-flow nasal cannula"
                            | "Supplemental oxygen"
                    )
            }
            OxygenFlow => {
                unit == Some("L/min")
                    && decimal()
                    && readings
                        .iter()
                        .any(|r| r.entry_type == OxygenSupport && r.value != "Room air")
            }
            _ => !ward,
        };
        if !valid {
            return Err(invalid());
        }
    }
    Ok(())
}
