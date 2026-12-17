use super::note_records::{check_deadline, digest, verify_actor, NoteActor};
use crate::PgPool;
use chrono::{DateTime, Utc};
use hms_domain::clinical_notes::{
    MedicalDischargeSummaryReceipt, SubmitMedicalDischargeSummaryRequest,
};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

type Tx<'a> = Transaction<'a, Postgres>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SubmissionError {
    Invalid,
    NotFound,
    AuthorRequired,
    SourceChanged,
    AlreadySubmitted,
    CaseNotPending,
}
impl std::fmt::Display for SubmissionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("medical discharge summary submission unavailable")
    }
}
impl std::error::Error for SubmissionError {}

#[derive(FromRow)]
struct Case {
    admission_case_id: Uuid,
    patient_id: Uuid,
    encounter_id: Option<Uuid>,
    requested: bool,
}

#[derive(FromRow)]
struct Saved {
    discharge_case_id: Uuid,
    note_id: Uuid,
    note_version: i64,
    template_revision_id: Uuid,
    submitted_by_user_id: Uuid,
    submitted_at: DateTime<Utc>,
}
impl Saved {
    fn receipt(self, client_request_id: Uuid, replayed: bool) -> MedicalDischargeSummaryReceipt {
        MedicalDischargeSummaryReceipt {
            client_request_id,
            discharge_case_id: self.discharge_case_id,
            note_id: self.note_id,
            note_version: self.note_version,
            template_revision_id: self.template_revision_id,
            submitted_by_user_id: self.submitted_by_user_id,
            submitted_at: self.submitted_at,
            replayed,
        }
    }
}

async fn scope(tx: &mut Tx<'_>, actor: &NoteActor, id: Uuid) -> anyhow::Result<Case> {
    let (admission, patient, encounter, status): (Uuid, Uuid, Option<Uuid>, String) =
        sqlx::query_as(
            "SELECT admission_case_id,patient_id,encounter_id,status FROM discharge_cases
         WHERE facility_id=$1 AND id=$2 FOR SHARE",
        )
        .bind(actor.facility_id)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or(SubmissionError::NotFound)?;
    let (inherited, admission_status): (Option<Uuid>, String) = sqlx::query_as(
        "SELECT encounter_id,status FROM admission_cases WHERE facility_id=$1 AND id=$2 AND patient_id=$3 FOR SHARE",
    ).bind(actor.facility_id).bind(admission).bind(patient).fetch_optional(&mut **tx).await?.ok_or(SubmissionError::NotFound)?;
    if encounter.zip(inherited).is_some_and(|(a, b)| a != b) {
        return Err(SubmissionError::NotFound.into());
    }
    Ok(Case {
        admission_case_id: admission,
        patient_id: patient,
        encounter_id: encounter.or(inherited),
        requested: status == "requested" && admission_status == "discharge_pending",
    })
}

async fn actor_practitioner(tx: &mut Tx<'_>, actor: &mut NoteActor) -> anyhow::Result<Uuid> {
    // A current ordinary author command has no administrative proxy lane.
    actor.override_ownership = false;
    verify_actor(tx, actor).await?;
    let (can_access, expires): (bool, Option<DateTime<Utc>>) = sqlx::query_as(
        "WITH point AS MATERIALIZED (SELECT clock_timestamp() AS at), permissions AS (
            SELECT permission_code FROM user_permissions WHERE user_id=$2
            UNION SELECT p.permission_code FROM permission_assignments p CROSS JOIN point n
                WHERE p.facility_id=$1 AND p.grantee_user_id=$2 AND p.scope_type='facility'
                  AND p.scope_id IS NULL AND p.status='active' AND p.starts_at<=n.at
                  AND (p.ends_at IS NULL OR p.ends_at>n.at)
            UNION SELECT d.permission_code FROM delegations d CROSS JOIN point n
                WHERE d.facility_id=$1 AND d.delegate_user_id=$2 AND d.status='active'
                  AND d.starts_at<=n.at AND (d.ends_at IS NULL OR d.ends_at>n.at)
         ) SELECT (SELECT count(*) FROM permissions WHERE permission_code IN ('clinical_documentation.view','clinical_documentation.manage','patient.demographics.view'))=3
             AND (SELECT count(*) FROM effective_user_patient_visibility WHERE user_id=$2 AND visibility IN ('demographics','full_clinical'))=2
             AND (SELECT count(*) FROM effective_user_features WHERE user_id=$2 AND feature_key IN ('patients','encounters','admissions'))=3,
             (SELECT min(boundary) FROM user_authority_boundaries b
                CROSS JOIN LATERAL (VALUES(b.starts_at),(b.ends_at)) boundaries(boundary)
                CROSS JOIN point n WHERE b.facility_id=$1 AND b.user_id=$2 AND boundary>n.at)",
    ).bind(actor.facility_id).bind(actor.user_id).fetch_one(&mut **tx).await?;
    if !actor.can_manage || !can_access {
        return Err(SubmissionError::AuthorRequired.into());
    }
    if let Some(expires) = expires {
        actor.authorization.valid_until = actor.authorization.valid_until.min(expires);
    }
    super::medication_access::require_current_features_tx(
        tx,
        actor.facility_id,
        actor.authorization.active_profile,
        &[
            hms_domain::deployment::FeatureKey::Admissions,
            hms_domain::deployment::FeatureKey::Patients,
        ],
    )
    .await
    .map_err(|error| {
        if error.is::<super::medication_access::MedicationAccessError>() {
            SubmissionError::AuthorRequired.into()
        } else {
            error
        }
    })?;
    sqlx::query_scalar("SELECT pp.id FROM practitioner_profiles pp JOIN staff_profiles sp ON (sp.facility_id,sp.id)=(pp.facility_id,pp.staff_id)
        JOIN users u ON (u.facility_id,u.id)=(sp.facility_id,sp.user_id) AND u.is_active
        WHERE pp.facility_id=$1 AND u.id=$2 FOR SHARE OF pp,sp")
        .bind(actor.facility_id).bind(actor.user_id).fetch_optional(&mut **tx).await?.ok_or_else(|| SubmissionError::AuthorRequired.into())
}

async fn original(tx: &mut Tx<'_>, actor: &NoteActor, key: Uuid) -> anyhow::Result<Option<Saved>> {
    Ok(sqlx::query_as("SELECT discharge_case_id,note_id,note_version,template_revision_id,submitted_by_user_id,submitted_at
        FROM medical_discharge_summary_submissions WHERE facility_id=$1 AND submitted_by_user_id=$2 AND request_hash=$3")
        .bind(actor.facility_id).bind(actor.user_id).bind(digest(key.as_bytes())).fetch_optional(&mut **tx).await?)
}

async fn patient(tx: &mut Tx<'_>, actor: &NoteActor, case: &Case) -> anyhow::Result<()> {
    let registered: Option<Uuid> = sqlx::query_scalar("SELECT id FROM patients WHERE facility_id=$1 AND id=$2 AND record_status='registered' AND vital_status<>'deceased' FOR SHARE")
        .bind(actor.facility_id).bind(case.patient_id).fetch_optional(&mut **tx).await?;
    registered.ok_or(SubmissionError::AuthorRequired)?;
    Ok(())
}

pub async fn submit(
    pool: &PgPool,
    mut actor: NoteActor,
    discharge: Uuid,
    input: SubmitMedicalDischargeSummaryRequest,
) -> anyhow::Result<MedicalDischargeSummaryReceipt> {
    if discharge.is_nil()
        || input.client_request_id.is_nil()
        || input.note_id.is_nil()
        || input.expected_version < 1
        || input.expected_template_revision_id.is_nil()
    {
        return Err(SubmissionError::Invalid.into());
    }
    let mut tx = pool.begin().await?;
    crate::laboratory_catalog::budget(&mut tx).await?;
    let case = scope(&mut tx, &actor, discharge).await?;
    // Note amendments lock the note before checking the current actor. Keep
    // that order while holding the discharge and admission scope first.
    let source_encounter: Option<Uuid> = sqlx::query_scalar(
        "SELECT encounter_id FROM clinical_notes WHERE facility_id=$1 AND patient_id=$2
         AND id=$3 AND created_by_user_id=$4 FOR SHARE",
    )
    .bind(actor.facility_id)
    .bind(case.patient_id)
    .bind(input.note_id)
    .bind(actor.user_id)
    .fetch_optional(&mut *tx)
    .await?
    .flatten();
    let practitioner = actor_practitioner(&mut tx, &mut actor).await?;
    patient(&mut tx, &actor, &case).await?;
    if let Some(saved) = original(&mut tx, &actor, input.client_request_id).await? {
        if (
            saved.discharge_case_id,
            saved.note_id,
            saved.note_version,
            saved.template_revision_id,
        ) != (
            discharge,
            input.note_id,
            input.expected_version,
            input.expected_template_revision_id,
        ) {
            return Err(SubmissionError::SourceChanged.into());
        }
        check_deadline(&mut tx, &actor).await?;
        tx.commit().await?;
        return Ok(saved.receipt(input.client_request_id, true));
    }
    let encounter = case.encounter_id.ok_or(SubmissionError::NotFound)?;
    if source_encounter != Some(encounter) {
        return Err(SubmissionError::NotFound.into());
    }
    if !case.requested {
        return Err(SubmissionError::CaseNotPending.into());
    }
    // The exact, currently locked authored note is also ordinary care evidence.
    let reviewed: Option<Uuid> = sqlx::query_scalar(
        "SELECT n.id FROM clinical_notes n
         JOIN clinical_note_versions v ON (v.facility_id,v.note_id,v.version)=(n.facility_id,n.id,n.version)
         JOIN encounters e ON (e.facility_id,e.patient_id,e.id)=(n.facility_id,n.patient_id,n.encounter_id)
         JOIN clinical_note_template_revisions r ON (r.facility_id,r.id)=(n.facility_id,n.template_revision_id)
         JOIN clinical_note_templates t ON (t.facility_id,t.id)=(r.facility_id,r.template_id)
         WHERE n.facility_id=$1 AND n.patient_id=$2 AND n.encounter_id=$3 AND n.id=$4
           AND n.created_by_user_id=$5 AND v.created_by_user_id=$5 AND v.body=n.body AND length(trim(v.body))>0
           AND n.note_type='doctor_note' AND lower(n.title)='discharge summary'
           AND n.version=$6 AND n.template_revision_id=$7
           AND t.is_active AND (t.visibility='facility_shared' OR t.owner_user_id=$5)
           AND r.note_type='doctor_note' AND r.is_active FOR SHARE OF n,t",
    ).bind(actor.facility_id).bind(case.patient_id).bind(encounter).bind(input.note_id).bind(actor.user_id)
        .bind(input.expected_version).bind(input.expected_template_revision_id).fetch_optional(&mut *tx).await?;
    if reviewed.is_none() {
        return Err(SubmissionError::SourceChanged.into());
    }
    check_deadline(&mut tx, &actor).await?;
    let saved: Option<Saved> = sqlx::query_as(
        "INSERT INTO medical_discharge_summary_submissions(id,facility_id,discharge_case_id,admission_case_id,patient_id,
            encounter_id,note_id,note_version,template_revision_id,submitted_by_user_id,practitioner_id,request_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING
         RETURNING discharge_case_id,note_id,note_version,template_revision_id,submitted_by_user_id,submitted_at",
    ).bind(Uuid::new_v4()).bind(actor.facility_id).bind(discharge).bind(case.admission_case_id).bind(case.patient_id)
        .bind(encounter).bind(input.note_id).bind(input.expected_version).bind(input.expected_template_revision_id)
        .bind(actor.user_id).bind(practitioner).bind(digest(input.client_request_id.as_bytes())).fetch_optional(&mut *tx).await?;
    let (saved, replayed) = if let Some(saved) = saved {
        sqlx::query("INSERT INTO audit_events(id,facility_id,actor_user_id,request_id,event_type,resource_type,resource_id,metadata)
            VALUES(gen_random_uuid(),$1,$2,$3,'discharge.medical_summary_submitted','discharge_case',$4,jsonb_build_object('note_version',$5::bigint))")
            .bind(actor.facility_id).bind(actor.user_id).bind(&actor.request_id).bind(discharge).bind(saved.note_version).execute(&mut *tx).await?;
        (saved, false)
    } else {
        let prior = original(&mut tx, &actor, input.client_request_id)
            .await?
            .ok_or(SubmissionError::AlreadySubmitted)?;
        if (
            prior.discharge_case_id,
            prior.note_id,
            prior.note_version,
            prior.template_revision_id,
        ) != (
            discharge,
            input.note_id,
            input.expected_version,
            input.expected_template_revision_id,
        ) {
            return Err(SubmissionError::SourceChanged.into());
        }
        (prior, true)
    };
    check_deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(saved.receipt(input.client_request_id, replayed))
}

pub async fn receipt(
    pool: &PgPool,
    mut actor: NoteActor,
    discharge: Uuid,
    key: Uuid,
) -> anyhow::Result<MedicalDischargeSummaryReceipt> {
    let mut tx = pool.begin().await?;
    crate::laboratory_catalog::budget(&mut tx).await?;
    let case = scope(&mut tx, &actor, discharge).await?;
    actor_practitioner(&mut tx, &mut actor).await?;
    patient(&mut tx, &actor, &case).await?;
    let saved = original(&mut tx, &actor, key)
        .await?
        .filter(|row| row.discharge_case_id == discharge)
        .ok_or(SubmissionError::NotFound)?;
    check_deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(saved.receipt(key, true))
}
