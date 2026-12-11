//! Decode observation numbers directly from their JSON decimal tokens.
//! Existing chart DTOs and non-observation serialization keep their wire shape.
use super::{ChartValue, RecordChartObservation};
use chrono::{DateTime, Utc};
use serde::{de, Deserialize, Deserializer};
use serde_json::value::RawValue;
use std::collections::BTreeMap;
use uuid::Uuid;

pub struct ExactObservationInput(pub RecordChartObservation);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WireObservation {
    client_request_id: Uuid,
    assignment_version: i32,
    measured_at: DateTime<Utc>,
    values: ExactObservationValues,
}

impl<'de> Deserialize<'de> for ExactObservationInput {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let wire = WireObservation::deserialize(deserializer)?;
        Ok(Self(RecordChartObservation {
            id: wire.client_request_id,
            assignment_version: wire.assignment_version,
            measured_at: wire.measured_at,
            values: wire.values.into_values(),
        }))
    }
}

pub struct ExactObservationValues(BTreeMap<String, ChartValue>);

impl ExactObservationValues {
    pub fn values(&self) -> &BTreeMap<String, ChartValue> {
        &self.0
    }

    pub fn into_values(self) -> BTreeMap<String, ChartValue> {
        self.0
    }
}

impl<'de> Deserialize<'de> for ExactObservationValues {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let wire = BTreeMap::<String, WireValue>::deserialize(deserializer)?;
        wire.into_iter()
            .map(|(key, value)| Ok((key, value.decode::<D::Error>()?)))
            .collect::<Result<_, D::Error>>()
            .map(Self)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WireValue {
    kind: String,
    value: Box<RawValue>,
}

impl WireValue {
    fn decode<E: de::Error>(self) -> Result<ChartValue, E> {
        let raw = self.value.get();
        match self.kind.as_str() {
            "number" => precise_number(raw).map(ChartValue::Number),
            "paired" => {
                let parts: BTreeMap<String, Box<RawValue>> =
                    serde_json::from_str(raw).map_err(E::custom)?;
                parts
                    .into_iter()
                    .map(|(key, part)| Ok((key, precise_number::<E>(part.get())?)))
                    .collect::<Result<_, E>>()
                    .map(ChartValue::Paired)
            }
            "text" => serde_json::from_str(raw)
                .map(ChartValue::Text)
                .map_err(E::custom),
            "choices" => serde_json::from_str(raw)
                .map(ChartValue::Choices)
                .map_err(E::custom),
            "boolean" => serde_json::from_str(raw)
                .map(ChartValue::Boolean)
                .map_err(E::custom),
            "body_map" => serde_json::from_str(raw)
                .map(ChartValue::BodyMap)
                .map_err(E::custom),
            _ => Err(E::unknown_variant(
                &self.kind,
                &["number", "paired", "text", "choices", "boolean", "body_map"],
            )),
        }
    }
}

fn precise_number<E: de::Error>(raw: &str) -> Result<f64, E> {
    // RawValue has already checked JSON syntax. Rust's decimal parser gives
    // the nearest f64, without the JSON fast parser's one-ULP double rounding.
    raw.parse::<f64>()
        .ok()
        .filter(|number| number.is_finite())
        .ok_or_else(|| E::custom("Expected a finite chart number."))
}
