use crate::care::AppointmentStatus;
use chrono::{DateTime, Duration, Months, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AppointmentSeriesOccurrence {
    pub session_id: Uuid,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub overbook_reason: Option<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateAppointmentSeriesRequest {
    pub client_request_id: Uuid,
    pub patient_id: Uuid,
    pub clinic_id: Uuid,
    pub service_id: Uuid,
    pub occurrences: Vec<AppointmentSeriesOccurrence>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AppointmentRecurrenceFrequency {
    Daily,
    Weekly,
    Monthly,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AppointmentSeriesRecurrenceRequest {
    pub patient_id: Uuid,
    pub clinic_id: Uuid,
    pub service_id: Uuid,
    pub anchor_session_id: Uuid,
    pub anchor_starts_at: DateTime<Utc>,
    pub anchor_ends_at: DateTime<Utc>,
    pub frequency: AppointmentRecurrenceFrequency,
    pub interval: u8,
    pub occurrence_count: u8,
}

impl AppointmentSeriesRecurrenceRequest {
    pub fn starts_at(&self, now: DateTime<Utc>) -> Option<Vec<DateTime<Utc>>> {
        if !(1..=52).contains(&self.interval)
            || !(2..=50).contains(&self.occurrence_count)
            || self.anchor_starts_at <= now
            || self.anchor_ends_at <= self.anchor_starts_at
            || self.anchor_starts_at.timestamp_subsec_nanos() % 1_000 != 0
            || self.anchor_ends_at.timestamp_subsec_nanos() % 1_000 != 0
        {
            return None;
        }
        let duration = self.anchor_ends_at - self.anchor_starts_at;
        let deadline = now.checked_add_signed(Duration::days(180))?;
        (0..u32::from(self.occurrence_count))
            .map(|index| {
                let step = index * u32::from(self.interval);
                let start = match self.frequency {
                    AppointmentRecurrenceFrequency::Daily => self
                        .anchor_starts_at
                        .checked_add_signed(Duration::days(i64::from(step))),
                    AppointmentRecurrenceFrequency::Weekly => self
                        .anchor_starts_at
                        .checked_add_signed(Duration::weeks(i64::from(step))),
                    AppointmentRecurrenceFrequency::Monthly => {
                        self.anchor_starts_at.checked_add_months(Months::new(step))
                    }
                }?;
                (start.checked_add_signed(duration)? <= deadline).then_some(start)
            })
            .collect()
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct AppointmentSeriesRecurrenceSlot {
    pub session_id: Uuid,
    pub practitioner_user_id: Option<Uuid>,
    pub session_name: String,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct AppointmentSeriesRecurrencePreview {
    pub slots: Vec<AppointmentSeriesRecurrenceSlot>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CancelFutureAppointmentsRequest {
    pub client_request_id: Uuid,
    pub expected_snapshot_token: String,
    pub reason: String,
}
#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
pub struct AppointmentSeriesListQuery {
    pub patient_id: Uuid,
    pub cursor: Option<String>,
    pub limit: Option<u8>,
}
#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct AppointmentSeriesListItem {
    pub id: Uuid,
    pub clinic_id: Uuid,
    pub clinic_name: String,
    pub service_id: Uuid,
    pub service_name: String,
    pub occurrence_count: i32,
    pub scheduled_count: i64,
    pub created_at: DateTime<Utc>,
}
#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct AppointmentSeriesMember {
    pub id: Uuid,
    pub clinic_session_id: Uuid,
    pub practitioner_user_id: Option<Uuid>,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub status: AppointmentStatus,
    pub cancellation_reason: Option<String>,
    pub created_at: DateTime<Utc>,
}
#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct AppointmentSeriesDetail {
    pub id: Uuid,
    pub patient_id: Uuid,
    pub patient_code: String,
    pub patient_display_name: String,
    pub clinic_id: Uuid,
    pub clinic_name: String,
    pub service_id: Uuid,
    pub service_name: String,
    pub snapshot_token: String,
    pub occurrence_count: i32,
    pub created_at: DateTime<Utc>,
    pub appointments: Vec<AppointmentSeriesMember>,
}
#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct AppointmentSeriesCancellationReceipt {
    pub series: AppointmentSeriesDetail,
    pub cutoff_at: DateTime<Utc>,
    pub cancelled_appointment_ids: Vec<Uuid>,
    pub retained_appointment_ids: Vec<Uuid>,
    pub cancelled_count: i32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn monthly_recurrence_clamps_from_original_utc_day_and_rejects_excess_horizon() {
        let now: DateTime<Utc> = "2028-01-01T00:00:00Z".parse().unwrap();
        let anchor: DateTime<Utc> = "2028-01-31T09:00:00Z".parse().unwrap();
        let mut request = AppointmentSeriesRecurrenceRequest {
            patient_id: Uuid::nil(),
            clinic_id: Uuid::nil(),
            service_id: Uuid::nil(),
            anchor_session_id: Uuid::nil(),
            anchor_starts_at: anchor,
            anchor_ends_at: anchor + Duration::minutes(30),
            frequency: AppointmentRecurrenceFrequency::Monthly,
            interval: 1,
            occurrence_count: 3,
        };
        assert_eq!(
            request.starts_at(now).unwrap(),
            [
                anchor,
                "2028-02-29T09:00:00Z".parse().unwrap(),
                "2028-03-31T09:00:00Z".parse().unwrap(),
            ]
        );
        request.occurrence_count = 12;
        assert!(request.starts_at(now).is_none());
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct AppointmentSeriesAutomation {
    pub version: i64,
    pub enabled: bool,
    pub service_identity_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateAppointmentSeriesAutomation {
    pub expected_version: i64,
    pub enabled: bool,
    pub service_identity_id: Uuid,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AppointmentSeriesScheduledOccurrence {
    pub session_id: Uuid,
    pub practitioner_user_id: Option<Uuid>,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateAppointmentSeriesScheduleRequest {
    pub client_request_id: Uuid,
    pub patient_id: Uuid,
    pub clinic_id: Uuid,
    pub service_id: Uuid,
    pub execute_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    pub occurrences: Vec<AppointmentSeriesScheduledOccurrence>,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
pub struct AppointmentSeriesScheduleListQuery {
    pub patient_id: Uuid,
    pub cursor: Option<String>,
    pub limit: Option<u8>,
}

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AppointmentSeriesScheduleReceiptQuery {
    pub patient_id: Uuid,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct AppointmentSeriesSchedule {
    pub id: Uuid,
    pub patient_id: Uuid,
    pub clinic_id: Uuid,
    pub service_id: Uuid,
    pub reviewed_at: DateTime<Utc>,
    pub execute_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    pub state: String,
    pub failure_code: Option<String>,
    pub blocking_reason: Option<String>,
    pub booking_series_id: Option<Uuid>,
    pub occurrences: Vec<AppointmentSeriesScheduledOccurrence>,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct AppointmentSeriesScheduleReceipt {
    pub client_request_id: Uuid,
    pub facility_id: Uuid,
    pub recorded_by_user_id: Uuid,
    pub schedule: AppointmentSeriesSchedule,
}
