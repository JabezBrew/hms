//! Read only the selected order's instructions and the patient safety fields
//! needed at dispensing. Neither queue rows nor issue receipts carry this data.
use super::medication_access::{self as access, MedicationActor};
use crate::{codec, PgPool};
use chrono::{DateTime, NaiveDate, Utc};
use hms_domain::{
    clinical::{PharmacyAllergy, PharmacyClinicalContext, PharmacyMedication},
    deployment::FeatureKey,
};
use sqlx::{types::Json, FromRow};
use uuid::Uuid;

const SAFETY_LIMIT: usize = 100;

#[derive(FromRow)]
struct SafetyRow {
    patient_code: Option<String>,
    date_of_birth: Option<NaiveDate>,
    sex: Option<String>,
    prescription_id: Option<Uuid>,
    take_home: bool,
    prescriber_name: Option<String>,
    instructions: Option<String>,
    ward_name: Option<String>,
    bed_label: Option<String>,
    weight: Option<String>,
    measured_at: Option<DateTime<Utc>>,
    allergies: Json<Vec<PharmacyAllergy>>,
    medications: Json<Vec<PharmacyMedication>>,
}

pub async fn pharmacy_clinical_context(
    pool: &PgPool,
    mut actor: MedicationActor,
    patient_id: Uuid,
    prescription_id: Option<Uuid>,
    can_access_admissions: bool,
) -> anyhow::Result<Option<PharmacyClinicalContext>> {
    let mut tx = pool.begin().await?;
    access::verify(
        &mut tx,
        &mut actor,
        &[FeatureKey::Patients, FeatureKey::Pharmacy],
    )
    .await?;
    access::local_patient(&mut tx, &actor, patient_id).await?;
    let facility = actor.identity.facility_id;
    let Some(row) = hms_observability::observe_db_query(
        "pharmacy.dispensing.safety",
        sqlx::query_as::<_, SafetyRow>(SAFETY_SQL)
            .bind(facility)
            .bind(patient_id)
            .bind(prescription_id)
            .bind((SAFETY_LIMIT + 1) as i64)
            .bind(can_access_admissions)
            .fetch_optional(&mut *tx),
    )
    .await?
    else {
        return Ok(None);
    };
    if row.take_home {
        let profile = actor
            .identity
            .authorization
            .as_ref()
            .ok_or(access::MedicationAccessError::AuthorityExpired)?
            .active_profile;
        access::require_current_features_tx(&mut tx, facility, profile, &[FeatureKey::Admissions])
            .await?;
    }
    let mut active_allergies = row.allergies.0;
    let mut order_relevant_medications = row.medications.0;
    let allergies_truncated = active_allergies.len() > SAFETY_LIMIT;
    let medications_truncated = order_relevant_medications.len() > SAFETY_LIMIT;
    active_allergies.truncate(SAFETY_LIMIT);
    order_relevant_medications.truncate(SAFETY_LIMIT);
    // Never infer a unit, fall back to an older weight after an invalid reading,
    // or forward arbitrary text from a historical observation value.
    let weight_kg = row
        .weight
        .as_deref()
        .filter(|value| value.len() <= 12 && value.bytes().all(|b| b.is_ascii_digit() || b == b'.'))
        .and_then(|value| value.parse::<f64>().ok())
        .filter(|value| value.is_finite() && *value > 0.);
    let result = PharmacyClinicalContext {
        patient_id,
        patient_code: row.patient_code,
        date_of_birth: row.date_of_birth,
        sex: row.sex.as_deref().map(codec::decode).transpose()?,
        prescription_id: row.prescription_id,
        prescriber_name: row.prescriber_name,
        instructions: row.instructions,
        ward_name: row.ward_name,
        bed_label: row.bed_label,
        weight_kg,
        weight_recorded_at: row.measured_at.filter(|_| weight_kg.is_some()),
        active_allergies,
        allergies_truncated,
        order_relevant_medications,
        medications_truncated,
    };
    access::deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(Some(result))
}

// All fields come from one statement snapshot. Each nested collection is
// independently bounded and deliberately excludes note text and prescribing reasons.
const SAFETY_SQL: &str = r#"
SELECT CASE WHEN rx.id IS NOT NULL THEN pt.patient_code END AS patient_code,
       CASE WHEN rx.id IS NOT NULL THEN pt.date_of_birth END AS date_of_birth,
       CASE WHEN rx.id IS NOT NULL THEN pt.sex END AS sex,
       rx.id AS prescription_id, rx.discharge_case_id IS NOT NULL AS take_home,
       author.display_name AS prescriber_name, NULLIF(rx.instructions, '') AS instructions,
       w.name AS ward_name, b.bed_code AS bed_label,
       CASE WHEN wt.unit = 'kg' THEN wt.value END AS weight, wt.measured_at,
       to_jsonb(ARRAY(
           SELECT jsonb_build_object('id', al.id, 'substance', al.substance,
                    'reaction', al.reaction, 'severity', al.severity)
           FROM patient_allergies al
           WHERE al.facility_id = pt.facility_id AND al.patient_id = pt.id AND al.status = 'active'
           ORDER BY al.created_at DESC, al.id DESC LIMIT $4
       )) AS allergies,
       to_jsonb(ARRAY(
           SELECT jsonb_build_object('id', med.id, 'medication_name', med.medication_name,
                    'dose', med.dose, 'route', med.route, 'frequency', med.frequency, 'status', med.status)
           FROM prescriptions med
           WHERE med.facility_id = pt.facility_id AND med.patient_id = pt.id
             AND med.status IN ('active', 'on_hold')
           ORDER BY med.prescribed_at DESC, med.id DESC LIMIT $4
       )) AS medications
FROM patients pt
LEFT JOIN prescriptions rx ON rx.facility_id = pt.facility_id AND rx.patient_id = pt.id AND rx.id = $3
LEFT JOIN users author ON author.id = rx.created_by_user_id AND author.facility_id = pt.facility_id
LEFT JOIN admission_cases a ON a.facility_id = pt.facility_id AND a.patient_id = pt.id
    AND a.status IN ('admitted', 'discharge_pending') AND rx.id IS NOT NULL
LEFT JOIN wards w ON w.facility_id = pt.facility_id AND w.id = a.ward_id
LEFT JOIN beds b ON b.facility_id = pt.facility_id AND b.ward_id = a.ward_id AND b.id = a.bed_id
LEFT JOIN LATERAL (
    SELECT c.value, c.unit, c.measured_at
    FROM chart_entries c
    WHERE c.facility_id = pt.facility_id AND c.patient_id = pt.id AND c.entry_type = 'weight'
      AND c.measured_at <= now() AND rx.id IS NOT NULL
    ORDER BY c.measured_at DESC, c.id DESC LIMIT 1
) wt ON TRUE
WHERE pt.facility_id = $1 AND pt.id = $2
  AND ($3::uuid IS NULL OR
       (rx.discharge_case_id IS NULL AND EXISTS (
          SELECT 1 FROM medication_courses c
          JOIN pharmacy_fulfillments f ON f.facility_id = c.facility_id AND f.medication_course_id = c.id
            AND f.patient_id = c.patient_id AND f.prescription_id = c.prescription_id
            AND f.admission_case_id = c.admission_case_id
          WHERE c.facility_id = pt.facility_id AND c.patient_id = pt.id AND c.prescription_id = rx.id
            AND c.admission_case_id = a.id AND f.status IN ('pending', 'partially_dispensed', 'dispensed')
            AND f.medication_name = rx.medication_name AND f.dose = rx.dose
            AND f.route = rx.route AND f.frequency = rx.frequency
            AND f.inventory_item_id IS NOT DISTINCT FROM rx.inventory_item_id
       )) OR ($5 AND EXISTS (
          SELECT 1 FROM discharge_prescription_supply_orders o
          WHERE o.facility_id = pt.facility_id AND o.patient_id = pt.id AND o.prescription_id = rx.id
            AND o.discharge_case_id = rx.discharge_case_id AND o.admission_case_id = a.id
            AND o.source_signature = discharge_prescription_supply_source_signature(rx)
       )))
"#;
