//! Local-only, authored cases. All event offsets are minutes from encounter start.
use super::*;
use serde::Deserialize;

mod events;

pub(super) fn staff_name(ordinal: u32) -> anyhow::Result<&'static str> {
    // Indexed in demo_staff_specs order. These are fictional identities.
    const NAMES: [&str; 35] = [
        "Dr Esi Nartey",
        "Dr Abdul Karim Fuseini",
        "Dr Kojo Mante",
        "Dr Mabel Adusei",
        "Dr Kwesi Lartey",
        "Dr Naana Ofori",
        "Dr Hannah Agyekum",
        "Dr Mawuli Klu",
        "Dr Afia Kwarteng",
        "Dr Faisal Salifu",
        "Dr Kofi Aidoo",
        "Dr Linda Quashie",
        "Vivian Asamoah",
        "Nana Yaw Osei",
        "Adjoa Mensima",
        "Fati Issah",
        "Seth Akoto",
        "Abigail Agyei",
        "Comfort Tetteh",
        "Francis Owusu",
        "Rita Nyarko",
        "Alice Aboagye",
        "Felicia Dapaah",
        "Priscilla Ababio",
        "Irene Amegashie",
        "Daniel Tandoh",
        "Abdul Rahman Yakubu",
        "Janet Arthur",
        "Selina Adom",
        "Bright Addai",
        "Nana Aba Yeboah",
        "Grace Afriyie",
        "Isaac Baah",
        "Patience Okyere",
        "Emmanuel Sarpong",
    ];
    NAMES
        .get(ordinal as usize - 1)
        .copied()
        .ok_or_else(|| anyhow::anyhow!("clinical roster mismatch"))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Case {
    first: String,
    last: String,
    sex: Sex,
    age_months: u32,
    ward: String,
    doctor: u32,
    nurse: u32,
    allergy: Option<[String; 3]>,
    encounters: Vec<Encounter>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Encounter {
    hours_ago: i64,
    // Inpatients have a bed and a next nursing action. Outpatients have a checkout.
    bed: Option<u32>,
    task: Option<[String; 2]>,
    checkout: Option<i64>,
    problem: Option<String>,
    observations: Vec<Observation>,
    notes: Vec<Note>,
    labs: Vec<Lab>,
    #[serde(default)]
    drugs: Vec<Drug>,
}

#[derive(Deserialize)]
struct Observation(i64, i32, i32, i32, i32, i32, f32);
#[derive(Deserialize)]
struct Note(i64, Author, String, String);
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Author {
    Doctor,
    Nurse,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Lab {
    at: i64,
    reason: String,
    // One specimen type per order. Null values mean awaiting collection.
    tests: std::collections::BTreeMap<String, Option<demo_panels::LabValue>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Drug {
    at: i64,
    name: String,
    dose: String,
    route: String,
    frequency: String,
    reason: String,
    days: i32,
    #[serde(default)]
    given: Vec<i64>,
    #[serde(default)]
    completed: bool,
}

struct Context {
    facility: Uuid,
    patient: Uuid,
    doctor: Uuid,
    nurse: Uuid,
    encounter: Uuid,
    admission: Option<Uuid>,
    visit: Option<Uuid>,
    start: DateTime<Utc>,
    end: DateTime<Utc>,
}

impl Context {
    fn time(&self, minute: i64) -> anyhow::Result<DateTime<Utc>> {
        let t = self.start + Duration::minutes(minute);
        ensure!(
            t >= self.start && t <= self.end,
            "event outside clinical episode"
        );
        Ok(t)
    }
}

pub(super) async fn seed(
    tx: &mut Transaction<'_, Postgres>,
    baseline: &BaselineProvisioning,
    config: DemoSeedConfig,
) -> anyhow::Result<()> {
    ensure!(
        baseline.deployment_profile == DeploymentProfile::Hospital && !baseline.seed_demo_patients,
        "clinical demo requires a fresh hospital"
    );
    sqlx::query("LOCK TABLE patients IN SHARE ROW EXCLUSIVE MODE NOWAIT")
        .execute(&mut **tx)
        .await?;
    let empty: bool = sqlx::query_scalar(
        "SELECT NOT EXISTS (SELECT FROM patients)
            AND NOT EXISTS (SELECT FROM staff_profiles)
            AND NOT EXISTS (SELECT FROM facilities WHERE id <> $1)",
    )
    .bind(baseline.facility_id)
    .fetch_one(&mut **tx)
    .await?;
    ensure!(empty, "clinical demo requires an empty database");
    let hospital = seed_demo_hospital_context(tx, baseline, true).await?;
    seed_chronicle_demo_ward_resources(tx, &hospital, &[]).await?;
    let now = Utc::now();
    let cases = [
        include_str!("respiratory.json"),
        include_str!("surgery.json"),
        include_str!("diabetes.json"),
        include_str!("antenatal.json"),
        include_str!("paediatrics.json"),
    ];
    ensure!(
        cases.len() == config.patient_count,
        "clinical cohort mismatch"
    );
    for (i, source) in cases.iter().enumerate() {
        let case: Case = serde_json::from_str(source)?;
        seed_case(tx, &hospital, case, i as u32 + 1, now).await?;
    }
    Ok(())
}

async fn seed_case(
    tx: &mut Transaction<'_, Postgres>,
    h: &DemoHospitalContext,
    case: Case,
    ordinal: u32,
    now: DateTime<Utc>,
) -> anyhow::Result<()> {
    let facility = h.facility_id;
    // Never let an old browser tab or draft resolve to a different patient.
    let patient = Uuid::new_v4();
    let ward = chronicle_demo_wards()
        .into_iter()
        .find(|w| w.bed_prefix == case.ward)
        .ok_or_else(|| anyhow::anyhow!("unknown clinical ward"))?;
    let doctor = demo_staff_user_id(case.doctor);
    let nurse = demo_staff_user_id(case.nurse);
    ensure!(
        h.doctors
            .iter()
            .any(|a| a.user_id == doctor && a.department == ward.department)
            && h.nurses
                .iter()
                .any(|a| a.user_id == nurse && a.department == ward.department),
        "clinical staff mismatch"
    );
    let created =
        now - Duration::hours(
            case.encounters
                .first()
                .ok_or_else(|| anyhow::anyhow!("missing clinical encounter"))?
                .hours_ago,
        ) - Duration::minutes(15);
    let dob = now.date_naive() - chrono::Months::new(case.age_months) - Duration::days(9);
    sqlx::query("INSERT INTO patients(id,facility_id,patient_code,first_name,last_name,date_of_birth,sex,status,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,'active',$8,$8)")
            .bind(patient)
            .bind(facility)
            .bind(format!("DEMO-{ordinal:04}"))
            .bind(&case.first)
            .bind(&case.last)
            .bind(dob)
            .bind(codec::encode(case.sex)?)
            .bind(created)
            .execute(&mut **tx).await?;
    for actor in [h.owner_user_id, doctor, nurse] {
        sqlx::query("INSERT INTO patient_contexts(id,facility_id,user_id,patient_id,context_kind,label,created_at,updated_at)
            VALUES(gen_random_uuid(),$1,$2,$3,'assigned',$4,$5,$5)")
            .bind(facility)
            .bind(actor)
            .bind(patient)
            .bind(ward.department)
            .bind(created)
            .execute(&mut **tx).await?;
    }
    if let Some([substance, reaction, severity]) = &case.allergy {
        sqlx::query("INSERT INTO patient_allergies(id,facility_id,patient_id,substance,reaction,severity,status,created_by_user_id,created_at,updated_at)
            VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,'active',$6,$7,$7)")
            .bind(facility)
            .bind(patient)
            .bind(substance)
            .bind(reaction)
            .bind(severity)
            .bind(nurse)
            .bind(created)
            .execute(&mut **tx).await?;
    }
    let mut latest = created;
    let mut previous = created;
    for (index, e) in case.encounters.iter().enumerate() {
        let start = now - Duration::hours(e.hours_ago);
        let ended = e.checkout.map(|m| start + Duration::minutes(m));
        let inpatient = e.bed.is_some();
        ensure!(
            inpatient == ended.is_none()
                && start > previous
                && start < now
                && ended.unwrap_or(now) <= now,
            "invalid clinical chronology"
        );
        previous = ended.unwrap_or(now);
        let visit = ended.map(|_| Uuid::new_v4());
        let c = Context {
            facility,
            patient,
            doctor,
            nurse,
            encounter: Uuid::new_v4(),
            visit,
            admission: e.bed.map(|_| Uuid::new_v4()),
            start,
            end: previous,
        };
        if let Some(visit) = visit {
            let clerk = h.actor_for(&h.receptionists, ordinal);
            let clinic = h.clinic_id_for(ward.department);
            let appointment = Uuid::new_v4();
            sqlx::query("INSERT INTO appointments(id,facility_id,patient_id,clinic_id,starts_at,ends_at,status,created_by_user_id,created_at,updated_at,appointment_type_id,practitioner_user_id)
                VALUES($1,$2,$3,$4,$5,$5+interval '30 minutes','completed',$6,$5-interval '15 minutes',$7,$8,$9)")
            .bind(appointment)
            .bind(facility)
            .bind(patient)
            .bind(clinic)
            .bind(start)
            .bind(clerk)
            .bind(ended)
            .bind(h.appointment_type_id)
            .bind(doctor)
            .execute(&mut **tx).await?;
            sqlx::query("INSERT INTO visits(id,facility_id,patient_id,appointment_id,clinic_id,status,checked_in_at,called_at,consultation_started_at,checked_out_at,created_by_user_id,created_at,updated_at)
                VALUES($1,$2,$3,$4,$5,'checked_out',$6-interval '12 minutes',$6-interval '2 minutes',$6,$7,$8,$6-interval '12 minutes',$7)")
            .bind(visit)
            .bind(facility)
            .bind(patient)
            .bind(appointment)
            .bind(clinic)
            .bind(start)
            .bind(ended)
            .bind(clerk)
            .execute(&mut **tx).await?;
        }
        sqlx::query("INSERT INTO encounters(id,facility_id,patient_id,visit_id,encounter_type,status,started_at,ended_at,created_by_user_id,created_at,updated_at)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$7,COALESCE($8,$7))")
            .bind(c.encounter)
            .bind(facility)
            .bind(patient)
            .bind(visit)
            .bind(if inpatient{"inpatient"}else{"outpatient"})
            .bind(if inpatient{"in_progress"}else{"finished"})
            .bind(start)
            .bind(ended)
            .bind(doctor)
            .execute(&mut **tx).await?;
        for (actor, role) in [(doctor, "attending"), (nurse, "nursing")] {
            sqlx::query("INSERT INTO encounter_care_team_assignments(id,encounter_id,user_id,role,is_active,created_by_user_id,created_at)
                VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6)")
            .bind(c.encounter)
            .bind(actor)
            .bind(role)
            .bind(inpatient)
            .bind(doctor)
            .bind(start)
            .execute(&mut **tx).await?;
        }
        if let Some(problem) = &e.problem {
            let t = c.time(18)?;
            sqlx::query("INSERT INTO patient_problems(id,facility_id,patient_id,label,status,onset_date,created_by_user_id,created_at,updated_at)
                VALUES(gen_random_uuid(),$1,$2,$3,'active',$4,$5,$6,$6)")
            .bind(facility)
            .bind(patient)
            .bind(problem)
            .bind(t.date_naive())
            .bind(doctor)
            .bind(t)
            .execute(&mut **tx).await?;
        }
        if let (Some(id), Some(bed)) = (c.admission, e.bed) {
            events::admit(tx, &c, ward, id, bed, &case, e).await?;
        }
        events::record(tx, &c, h, e).await?;
        if visit.is_some() {
            events::consultation(
                tx,
                &c,
                h.actor_for(&h.receptionists, ordinal),
                ordinal * 100 + index as u32 + 1,
            )
            .await?;
        }
        latest = c.time(
            e.notes
                .last()
                .ok_or_else(|| anyhow::anyhow!("missing clinical note"))?
                .0,
        )?;
    }
    sqlx::query("INSERT INTO patient_chronicle_read_models(patient_id,facility_id,summary_status,latest_event_at,updated_at) VALUES($1,$2,'active',$3,$3)")
            .bind(patient)
            .bind(facility)
            .bind(latest)
            .execute(&mut **tx).await?;
    Ok(())
}
