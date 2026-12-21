pub mod charting;
pub mod medical_discharge_summary;
pub mod medication_access;
pub mod note_previews;
pub mod note_records;
pub mod note_templates;
mod pharmacy_context;
pub use pharmacy_context::pharmacy_clinical_context;
pub mod prescription_courses;
pub mod stock_basis;
pub mod template_render;

use anyhow::Context;
use chrono::{DateTime, NaiveDate, Utc};
use hms_domain::clinical::{
    AllergyListItem, AllergySeverity, AllergyStatus, ChartEntryListItem, ChartEntryType,
    ClinicalNoteDetail, ClinicalNoteListItem, ClinicalNoteStatus, ClinicalNoteTemplate,
    ClinicalNoteType, ClinicalNoteVersion, LaboratoryClinicalContext, PatientChronicleSummary,
    PrescriptionListItem, PrescriptionStatus, PrnPolicy, PrnPolicyRequest, ProblemArtifactKind,
    ProblemArtifactLinkItem, ProblemListItem, ProblemStatus, UpdateAllergyRequest,
    UpdatePrescriptionRequest, UpdateProblemRequest,
};
use hms_domain::patients::{PatientDetail, PatientRecord};
use hms_observability::observe_db_query;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value as JsonValue};
use sqlx::{FromRow, Postgres, QueryBuilder, Transaction};
use uuid::Uuid;

use crate::admin::{insert_audit_event, NewAuditEvent};
use crate::codec;
use crate::PgPool;

#[derive(Clone, Debug)]
pub struct ClinicalCursor {
    pub occurred_at: DateTime<Utc>,
    pub id: Uuid,
}

/// Facility prescribing choices; no stock, pricing, supplier or patient payload.
pub async fn list_medication_catalog(
    pool: &PgPool,
    facility_id: Uuid,
    cursor: Option<ClinicalCursor>,
    limit: i64,
    search: Option<&str>,
) -> anyhow::Result<Vec<hms_domain::clinical::MedicationCatalogItem>> {
    #[derive(FromRow)]
    struct CatalogRow {
        id: Uuid,
        code: String,
        name: String,
        unit: String,
        controlled: bool,
        updated_at: DateTime<Utc>,
    }
    let mut query = QueryBuilder::<Postgres>::new(
        "SELECT id, code, name, unit, (controlled OR item_type='controlled_substance') AS controlled, updated_at FROM inventory_items WHERE facility_id = ",
    );
    query.push_bind(facility_id);
    query.push(" AND is_active AND item_type IN ('medication', 'controlled_substance')");
    if let Some(search) = search.filter(|value| !value.is_empty()) {
        let escaped = search
            .to_lowercase()
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let pattern = format!("%{escaped}%");
        query.push(" AND (lower(name) LIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\' OR lower(code) LIKE ");
        query.push_bind(pattern);
        query.push(" ESCAPE '\\')");
    }
    if let Some(cursor) = cursor {
        query.push(" AND (updated_at, id) < (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }
    query.push(" ORDER BY updated_at DESC, id DESC LIMIT ");
    query.push_bind(limit.clamp(1, 101));
    let rows = query.build_query_as::<CatalogRow>().fetch_all(pool).await?;
    Ok(rows
        .into_iter()
        .map(|row| hms_domain::clinical::MedicationCatalogItem {
            id: row.id,
            code: row.code,
            name: row.name,
            unit: row.unit,
            controlled: row.controlled,
            updated_at: row.updated_at,
        })
        .collect())
}

#[derive(Clone, Debug)]
pub struct NoteContext {
    pub id: Uuid,
    pub patient_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewClinicalNote {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub patient_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub note_type: ClinicalNoteType,
    pub title: String,
    pub body: String,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewClinicalNoteTemplate {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub title: String,
    pub note_type: ClinicalNoteType,
    pub body_template: String,
}

#[derive(Clone, Debug)]
pub struct UpdateClinicalNoteTemplate {
    pub title: Option<String>,
    pub note_type: Option<ClinicalNoteType>,
    pub body_template: Option<String>,
    pub is_active: Option<bool>,
}

#[derive(Clone, Debug)]
pub struct NewProblem {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub patient_id: Uuid,
    pub label: String,
    pub onset_date: Option<NaiveDate>,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewAllergy {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub patient_id: Uuid,
    pub substance: String,
    pub reaction: Option<String>,
    pub severity: AllergySeverity,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewPrescription {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub patient_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub visit_id: Option<Uuid>,
    pub discharge_case_id: Option<Uuid>,
    pub medication_name: String,
    pub dose: String,
    pub route: String,
    pub frequency: String,
    pub inventory_item_id: Option<Uuid>,
    pub start_date: Option<NaiveDate>,
    pub duration_days: Option<i32>,
    pub first_dose_at: Option<DateTime<Utc>>,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewChartEntry {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub patient_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub visit_id: Option<Uuid>,
    pub entry_type: ChartEntryType,
    pub measured_at: DateTime<Utc>,
    pub value: String,
    pub unit: Option<String>,
    pub actor_user_id: Uuid,
}

#[derive(Clone, Debug)]
pub struct NewProblemArtifactLink {
    pub id: Uuid,
    pub facility_id: Uuid,
    pub patient_id: Uuid,
    pub problem_id: Uuid,
    pub artifact_kind: ProblemArtifactKind,
    pub artifact_id: Uuid,
    pub actor_user_id: Uuid,
    pub request_id: Option<String>,
}

#[derive(Clone, Debug, FromRow)]
struct TemplateRow {
    id: Uuid,
    title: String,
    note_type: String,
    body_template: String,
    is_active: bool,
}

#[derive(Clone, Debug, FromRow)]
struct NoteRow {
    id: Uuid,
    patient_id: Uuid,
    encounter_id: Option<Uuid>,
    note_type: String,
    title: String,
    status: String,
    version: i64,
    updated_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct NoteDetailRow {
    id: Uuid,
    patient_id: Uuid,
    encounter_id: Option<Uuid>,
    note_type: String,
    title: String,
    body: String,
    status: String,
    version: i64,
    updated_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct NoteVersionRow {
    id: Uuid,
    note_id: Uuid,
    version: i64,
    body: String,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct ProblemRow {
    id: Uuid,
    patient_id: Uuid,
    label: String,
    status: String,
    onset_date: Option<NaiveDate>,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct ProblemArtifactLinkRow {
    id: Uuid,
    patient_id: Uuid,
    problem_id: Uuid,
    artifact_kind: String,
    artifact_id: Uuid,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct AllergyRow {
    id: Uuid,
    patient_id: Uuid,
    substance: String,
    reaction: Option<String>,
    severity: String,
    status: String,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct PrescriptionRow {
    prn_policy: Option<sqlx::types::Json<PrnPolicy>>,
    id: Uuid,
    patient_id: Uuid,
    encounter_id: Option<Uuid>,
    visit_id: Option<Uuid>,
    discharge_case_id: Option<Uuid>,
    medication_name: String,
    dose: String,
    route: String,
    frequency: String,
    inventory_item_id: Option<Uuid>,
    start_date: Option<NaiveDate>,
    duration_days: Option<i32>,
    first_dose_at: Option<DateTime<Utc>>,
    status: String,
    prescribed_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow)]
struct ChartEntryRow {
    id: Uuid,
    observation_round_id: Option<Uuid>,
    patient_id: Uuid,
    encounter_id: Option<Uuid>,
    visit_id: Option<Uuid>,
    entry_type: String,
    measured_at: DateTime<Utc>,
    value: String,
    unit: Option<String>,
}

#[derive(Clone, Debug, FromRow)]
struct NoteContextRow {
    id: Uuid,
    patient_id: Uuid,
}

#[derive(Clone, Debug, FromRow)]
struct ChronicleSectionsRow {
    notes: JsonValue,
    problems: JsonValue,
    allergies: JsonValue,
    prescriptions: JsonValue,
    chart_entries: JsonValue,
}

#[derive(Clone, Debug, Default)]
pub struct ChronicleTimelineFilters {
    /// Derived by the service from current access, never from query parameters.
    pub include_note_previews: bool,
    pub include_unverified_lab_values: bool,
    pub entry_type: Option<String>,
    pub search: Option<String>,
    pub encounter_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ChronicleEncounterRead {
    pub id: Uuid,
    pub patient_id: Uuid,
    pub visit_id: Option<Uuid>,
    pub encounter_type: String,
    pub status: String,
    pub started_at: DateTime<Utc>,
    pub ended_at: Option<DateTime<Utc>>,
    pub admission: Option<ChronicleAdmissionRead>,
    pub admission_link_ambiguous: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ChronicleAdmissionRead {
    pub admission_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub placement_revision: i64,
    pub patient_id: Uuid,
    pub ward_id: Uuid,
    pub ward_name: String,
    pub bed_id: Option<Uuid>,
    pub bed_code: Option<String>,
    pub status: String,
    pub admitted_at: Option<DateTime<Utc>>,
    pub discharged_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ChronicleCareTeamMemberRead {
    pub assignment_id: Uuid,
    pub encounter_id: Uuid,
    pub user_id: Uuid,
    pub display_name: String,
    pub role: String,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ChronicleLabResultRead {
    pub investigation_total: i64,
    pub is_critical: bool,
    pub panels: Vec<hms_domain::clinical::ChroniclePanel>,
    pub previous: Vec<hms_domain::clinical::ChronicleLabPoint>,
    pub ordered_definition: hms_domain::laboratory::LabOrderedDefinition,
    pub id: Uuid,
    pub order_id: Uuid,
    pub specimen_id: Uuid,
    pub patient_id: Uuid,
    pub patient_code: String,
    pub test_id: Uuid,
    pub test_name: String,
    pub value: String,
    pub unit: Option<String>,
    pub status: String,
    pub entered_at: DateTime<Utc>,
    pub verified_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Deserialize, FromRow)]
pub struct ChronicleTimelineEntryRead {
    pub entry_id: Uuid,
    pub entry_type: String,
    pub occurred_at: DateTime<Utc>,
    pub encounter_id: Option<Uuid>,
    pub title: String,
    pub summary: Option<String>,
    pub data: JsonValue,
}

#[derive(Clone, Debug)]
pub struct PatientChronicleStartupRead {
    pub active_encounter: Option<ChronicleEncounterRead>,
    pub active_admission: Option<ChronicleAdmissionRead>,
    pub encounters: Vec<ChronicleEncounterRead>,
    pub care_team: Vec<ChronicleCareTeamMemberRead>,
    pub notes: Vec<ClinicalNoteListItem>,
    pub problems: Vec<ProblemListItem>,
    pub allergies: Vec<AllergyListItem>,
    pub prescriptions: Vec<PrescriptionListItem>,
    pub active_medications: Vec<hms_domain::clinical::ChronicleRegimen>,
    pub chart_entries: Vec<ChartEntryListItem>,
    pub lab_results: Vec<ChronicleLabResultRead>,
    pub timeline_entries: Vec<ChronicleTimelineEntryRead>,
}

#[derive(Clone, Debug, FromRow)]
struct ChronicleStartupRow {
    active_encounter: JsonValue,
    active_admission: JsonValue,
    encounters: JsonValue,
    care_team: JsonValue,
    notes: JsonValue,
    problems: JsonValue,
    allergies: JsonValue,
    prescriptions: JsonValue,
    active_medications: JsonValue,
    chart_entries: JsonValue,
    lab_results: JsonValue,
    timeline_entries: JsonValue,
}

pub async fn list_note_templates(
    pool: &PgPool,
    facility_id: Uuid,
    limit: i64,
) -> anyhow::Result<Vec<ClinicalNoteTemplate>> {
    let rows = sqlx::query_as::<_, TemplateRow>(
        r#"
        SELECT id, title, note_type, body_template, is_active
        FROM clinical_note_templates
        WHERE facility_id = $1 AND is_active = TRUE
        ORDER BY title ASC, id ASC
        LIMIT $2
        "#,
    )
    .bind(facility_id)
    .bind(limit)
    .fetch_all(pool)
    .await?;
    rows.into_iter().map(template_from_row).collect()
}

pub async fn get_note_template(
    pool: &PgPool,
    facility_id: Uuid,
    template_id: Uuid,
) -> anyhow::Result<Option<ClinicalNoteTemplate>> {
    let row = sqlx::query_as::<_, TemplateRow>(
        r#"
        SELECT id, title, note_type, body_template, is_active
        FROM clinical_note_templates
        WHERE facility_id = $1 AND id = $2 AND is_active = TRUE
        "#,
    )
    .bind(facility_id)
    .bind(template_id)
    .fetch_optional(pool)
    .await?;
    row.map(template_from_row).transpose()
}

/// Trusted provisioning helper. Public writes use note_templates commands.
pub async fn create_note_template(
    pool: &PgPool,
    template: NewClinicalNoteTemplate,
) -> anyhow::Result<ClinicalNoteTemplate> {
    let mut tx = pool.begin().await?;
    let revision = Uuid::new_v4();
    let row=sqlx::query_as::<_,TemplateRow>("INSERT INTO clinical_note_templates(id,facility_id,title,note_type,body_template,current_revision_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,title,note_type,body_template,is_active")
        .bind(template.id).bind(template.facility_id).bind(template.title).bind(codec::encode(template.note_type)?).bind(template.body_template).bind(revision).fetch_one(&mut *tx).await?;
    sqlx::query("INSERT INTO clinical_note_template_revisions(id,facility_id,template_id,version,title,note_type,body_template,is_active,imported_legacy) SELECT $3,facility_id,id,current_revision,title,note_type,body_template,is_active,true FROM clinical_note_templates WHERE facility_id=$1 AND id=$2 ON CONFLICT DO NOTHING").bind(template.facility_id).bind(template.id).bind(revision).execute(&mut *tx).await?;
    tx.commit().await?;
    template_from_row(row)
}
/// Trusted import/provisioning compatibility; does not invent an owner or author.
pub async fn update_note_template(
    pool: &PgPool,
    facility_id: Uuid,
    template_id: Uuid,
    update: UpdateClinicalNoteTemplate,
) -> anyhow::Result<Option<ClinicalNoteTemplate>> {
    let mut tx = pool.begin().await?;
    let revision = Uuid::new_v4();
    let row=sqlx::query_as::<_,TemplateRow>("UPDATE clinical_note_templates SET title=COALESCE($3,title),note_type=COALESCE($4,note_type),body_template=COALESCE($5,body_template),is_active=COALESCE($6,is_active),updated_at=clock_timestamp(),current_revision=current_revision+1,current_revision_id=$7 WHERE facility_id=$1 AND id=$2 RETURNING id,title,note_type,body_template,is_active").bind(facility_id).bind(template_id).bind(update.title).bind(update.note_type.map(codec::encode).transpose()?).bind(update.body_template).bind(update.is_active).bind(revision).fetch_optional(&mut *tx).await?;
    if row.is_some() {
        sqlx::query("INSERT INTO clinical_note_template_revisions(id,facility_id,template_id,version,title,note_type,body_template,is_active,imported_legacy) SELECT $3,facility_id,id,current_revision,title,note_type,body_template,is_active,true FROM clinical_note_templates WHERE facility_id=$1 AND id=$2").bind(facility_id).bind(template_id).bind(revision).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    row.map(template_from_row).transpose()
}

pub async fn deactivate_note_template(
    pool: &PgPool,
    facility_id: Uuid,
    template_id: Uuid,
) -> anyhow::Result<Option<ClinicalNoteTemplate>> {
    update_note_template(
        pool,
        facility_id,
        template_id,
        UpdateClinicalNoteTemplate {
            title: None,
            note_type: None,
            body_template: None,
            is_active: Some(false),
        },
    )
    .await
}

pub async fn list_notes(
    pool: &PgPool,
    facility_id: Uuid,
    patient_id: Uuid,
    encounter_id: Option<Uuid>,
    cursor: Option<ClinicalCursor>,
    limit: i64,
) -> anyhow::Result<Vec<ClinicalNoteListItem>> {
    let mut query = QueryBuilder::<Postgres>::new(
        r#"
        SELECT id, patient_id, encounter_id, note_type, title, status, version, updated_at
        FROM clinical_notes
        WHERE facility_id =
        "#,
    );
    query.push_bind(facility_id);
    query.push(" AND patient_id = ");
    query.push_bind(patient_id);
    if let Some(encounter_id) = encounter_id {
        query.push(" AND encounter_id = ");
        query.push_bind(encounter_id);
    }
    if let Some(cursor) = cursor {
        query.push(" AND (updated_at, id) < (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }
    query.push(" ORDER BY updated_at DESC, id DESC LIMIT ");
    query.push_bind(limit);
    let rows = query.build_query_as::<NoteRow>().fetch_all(pool).await?;
    rows.into_iter().map(note_from_row).collect()
}

pub async fn create_note(
    pool: &PgPool,
    note: NewClinicalNote,
) -> anyhow::Result<ClinicalNoteListItem> {
    let mut transaction = pool.begin().await?;
    let row = sqlx::query_as::<_, NoteRow>(
        r#"
        INSERT INTO clinical_notes (
            id,
            facility_id,
            patient_id,
            encounter_id,
            note_type,
            title,
            body,
            status,
            created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING id, patient_id, encounter_id, note_type, title, status, version, updated_at
        "#,
    )
    .bind(note.id)
    .bind(note.facility_id)
    .bind(note.patient_id)
    .bind(note.encounter_id)
    .bind(codec::encode(note.note_type)?)
    .bind(&note.title)
    .bind(&note.body)
    .bind(codec::encode(ClinicalNoteStatus::Draft)?)
    .bind(note.actor_user_id)
    .fetch_one(&mut *transaction)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO clinical_note_versions (id, note_id, version, body, created_by_user_id)
        VALUES ($1, $2, 1, $3, $4)
        "#,
    )
    .bind(Uuid::new_v4())
    .bind(note.id)
    .bind(&note.body)
    .bind(note.actor_user_id)
    .execute(&mut *transaction)
    .await?;

    transaction.commit().await?;
    note_from_row(row)
}

pub async fn get_note_context(
    pool: &PgPool,
    facility_id: Uuid,
    note_id: Uuid,
) -> anyhow::Result<Option<NoteContext>> {
    Ok(sqlx::query_as::<_, NoteContextRow>(
        "SELECT id, patient_id FROM clinical_notes WHERE facility_id = $1 AND id = $2",
    )
    .bind(facility_id)
    .bind(note_id)
    .fetch_optional(pool)
    .await?
    .map(|row| NoteContext {
        id: row.id,
        patient_id: row.patient_id,
    }))
}

pub async fn get_note_detail(
    pool: &PgPool,
    facility_id: Uuid,
    note_id: Uuid,
) -> anyhow::Result<Option<ClinicalNoteDetail>> {
    let row = sqlx::query_as::<_, NoteDetailRow>(
        r#"
        SELECT id, patient_id, encounter_id, note_type, title, body, status, version, updated_at
        FROM clinical_notes
        WHERE facility_id = $1 AND id = $2
        "#,
    )
    .bind(facility_id)
    .bind(note_id)
    .fetch_optional(pool)
    .await?;
    row.map(note_detail_from_row).transpose()
}

pub async fn list_note_versions(
    pool: &PgPool,
    note_id: Uuid,
) -> anyhow::Result<Vec<ClinicalNoteVersion>> {
    let rows = sqlx::query_as::<_, NoteVersionRow>(
        r#"
        SELECT id, note_id, version, body, created_at
        FROM clinical_note_versions
        WHERE note_id = $1
        ORDER BY version DESC
        LIMIT 100
        "#,
    )
    .bind(note_id)
    .fetch_all(pool)
    .await?;
    rows.into_iter().map(note_version_from_row).collect()
}

pub async fn create_note_version(
    pool: &PgPool,
    note_id: Uuid,
    body: String,
    actor_user_id: Uuid,
) -> anyhow::Result<ClinicalNoteVersion> {
    let mut transaction = pool.begin().await?;
    let version = sqlx::query_scalar::<_, i64>(
        r#"
        UPDATE clinical_notes
        SET version = version + 1,
            body = $1,
            status = $2,
            updated_at = now()
        WHERE id = $3
        RETURNING version
        "#,
    )
    .bind(&body)
    .bind(codec::encode(ClinicalNoteStatus::Amended)?)
    .bind(note_id)
    .fetch_one(&mut *transaction)
    .await?;

    let row = sqlx::query_as::<_, NoteVersionRow>(
        r#"
        INSERT INTO clinical_note_versions (id, note_id, version, body, created_by_user_id)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, note_id, version, body, created_at
        "#,
    )
    .bind(Uuid::new_v4())
    .bind(note_id)
    .bind(version)
    .bind(body)
    .bind(actor_user_id)
    .fetch_one(&mut *transaction)
    .await?;

    transaction.commit().await?;
    note_version_from_row(row)
}

pub async fn list_problems(
    pool: &PgPool,
    facility_id: Uuid,
    patient_id: Uuid,
    cursor: Option<ClinicalCursor>,
    limit: i64,
) -> anyhow::Result<Vec<ProblemListItem>> {
    let mut query =
        patient_table_query("patient_problems", "label, status, onset_date, created_at");
    apply_patient_cursor(
        &mut query,
        facility_id,
        patient_id,
        "created_at",
        cursor,
        limit,
    );
    let rows = query.build_query_as::<ProblemRow>().fetch_all(pool).await?;
    rows.into_iter().map(problem_from_row).collect()
}

pub async fn create_problem(pool: &PgPool, problem: NewProblem) -> anyhow::Result<ProblemListItem> {
    let row = sqlx::query_as::<_, ProblemRow>(
        r#"
        INSERT INTO patient_problems (
            id, facility_id, patient_id, label, status, onset_date, created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, patient_id, label, status, onset_date, created_at
        "#,
    )
    .bind(problem.id)
    .bind(problem.facility_id)
    .bind(problem.patient_id)
    .bind(problem.label)
    .bind(codec::encode(ProblemStatus::Active)?)
    .bind(problem.onset_date)
    .bind(problem.actor_user_id)
    .fetch_one(pool)
    .await?;
    problem_from_row(row)
}

pub async fn get_problem(
    pool: &PgPool,
    facility_id: Uuid,
    problem_id: Uuid,
) -> anyhow::Result<Option<ProblemListItem>> {
    let row = sqlx::query_as::<_, ProblemRow>(
        r#"
        SELECT id, patient_id, label, status, onset_date, created_at
        FROM patient_problems
        WHERE facility_id = $1
          AND id = $2
        "#,
    )
    .bind(facility_id)
    .bind(problem_id)
    .fetch_optional(pool)
    .await?;

    row.map(problem_from_row).transpose()
}

pub async fn update_problem_status(
    pool: &PgPool,
    facility_id: Uuid,
    problem_id: Uuid,
    status: ProblemStatus,
) -> anyhow::Result<Option<ProblemListItem>> {
    let row = sqlx::query_as::<_, ProblemRow>(
        r#"
        UPDATE patient_problems
        SET status = $1
        WHERE facility_id = $2
          AND id = $3
        RETURNING id, patient_id, label, status, onset_date, created_at
        "#,
    )
    .bind(codec::encode(status)?)
    .bind(facility_id)
    .bind(problem_id)
    .fetch_optional(pool)
    .await?;

    row.map(problem_from_row).transpose()
}

pub async fn update_problem(
    pool: &PgPool,
    facility_id: Uuid,
    problem_id: Uuid,
    update: UpdateProblemRequest,
) -> anyhow::Result<Option<ProblemListItem>> {
    let status = update.status.map(codec::encode).transpose()?;
    let row = sqlx::query_as::<_, ProblemRow>(
        r#"
        UPDATE patient_problems
        SET label = COALESCE($1, label),
            onset_date = COALESCE($2, onset_date),
            status = COALESCE($3, status)
        WHERE facility_id = $4
          AND id = $5
        RETURNING id, patient_id, label, status, onset_date, created_at
        "#,
    )
    .bind(update.label)
    .bind(update.onset_date)
    .bind(status)
    .bind(facility_id)
    .bind(problem_id)
    .fetch_optional(pool)
    .await?;

    row.map(problem_from_row).transpose()
}

pub async fn create_problem_artifact_link(
    pool: &PgPool,
    link: NewProblemArtifactLink,
) -> anyhow::Result<Option<ProblemArtifactLinkItem>> {
    let problem_patient_id = sqlx::query_scalar::<_, Uuid>(
        r#"
        SELECT patient_id
        FROM patient_problems
        WHERE facility_id = $1
          AND id = $2
        "#,
    )
    .bind(link.facility_id)
    .bind(link.problem_id)
    .fetch_optional(pool)
    .await?;

    let Some(problem_patient_id) = problem_patient_id else {
        return Ok(None);
    };

    let Some(artifact_patient_id) =
        artifact_patient_id(pool, link.facility_id, link.artifact_kind, link.artifact_id).await?
    else {
        return Ok(None);
    };

    if problem_patient_id != link.patient_id || artifact_patient_id != link.patient_id {
        return Ok(None);
    }

    let row = sqlx::query_as::<_, ProblemArtifactLinkRow>(
        r#"
        INSERT INTO problem_artifact_links (
            id,
            facility_id,
            patient_id,
            problem_id,
            artifact_kind,
            artifact_id,
            created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (problem_id, artifact_kind, artifact_id)
        DO UPDATE SET problem_id = EXCLUDED.problem_id
        RETURNING id, patient_id, problem_id, artifact_kind, artifact_id, created_at
        "#,
    )
    .bind(link.id)
    .bind(link.facility_id)
    .bind(link.patient_id)
    .bind(link.problem_id)
    .bind(codec::encode(link.artifact_kind)?)
    .bind(link.artifact_id)
    .bind(link.actor_user_id)
    .fetch_one(pool)
    .await?;

    insert_audit_event(
        pool,
        NewAuditEvent {
            facility_id: link.facility_id,
            actor_user_id: Some(link.actor_user_id),
            request_id: link.request_id,
            event_type: "problem_artifact_link.created".to_owned(),
            resource_type: "problem_artifact_link".to_owned(),
            resource_id: Some(row.id),
            metadata: json!({
                "artifact_kind": row.artifact_kind,
                "artifact_id": row.artifact_id,
            }),
        },
    )
    .await?;

    problem_artifact_link_from_row(row).map(Some)
}

pub async fn list_problem_artifact_links(
    pool: &PgPool,
    facility_id: Uuid,
    artifact_kind: ProblemArtifactKind,
    artifact_id: Uuid,
) -> anyhow::Result<Vec<ProblemArtifactLinkItem>> {
    let rows = sqlx::query_as::<_, ProblemArtifactLinkRow>(
        r#"
        SELECT id, patient_id, problem_id, artifact_kind, artifact_id, created_at
        FROM problem_artifact_links
        WHERE facility_id = $1
          AND artifact_kind = $2
          AND artifact_id = $3
        ORDER BY created_at DESC, id DESC
        LIMIT 100
        "#,
    )
    .bind(facility_id)
    .bind(codec::encode(artifact_kind)?)
    .bind(artifact_id)
    .fetch_all(pool)
    .await?;

    rows.into_iter()
        .map(problem_artifact_link_from_row)
        .collect()
}

pub async fn delete_problem_artifact_link(
    pool: &PgPool,
    facility_id: Uuid,
    link_id: Uuid,
    actor_user_id: Uuid,
    request_id: Option<String>,
) -> anyhow::Result<Option<ProblemArtifactLinkItem>> {
    let row = sqlx::query_as::<_, ProblemArtifactLinkRow>(
        r#"
        DELETE FROM problem_artifact_links
        WHERE facility_id = $1
          AND id = $2
        RETURNING id, patient_id, problem_id, artifact_kind, artifact_id, created_at
        "#,
    )
    .bind(facility_id)
    .bind(link_id)
    .fetch_optional(pool)
    .await?;

    if let Some(row) = row {
        insert_audit_event(
            pool,
            NewAuditEvent {
                facility_id,
                actor_user_id: Some(actor_user_id),
                request_id,
                event_type: "problem_artifact_link.deleted".to_owned(),
                resource_type: "problem_artifact_link".to_owned(),
                resource_id: Some(row.id),
                metadata: json!({
                    "artifact_kind": row.artifact_kind,
                    "artifact_id": row.artifact_id,
                }),
            },
        )
        .await?;
        return problem_artifact_link_from_row(row).map(Some);
    }

    Ok(None)
}

pub async fn laboratory_clinical_context(
    pool: &PgPool,
    facility_id: Uuid,
    order_id: Uuid,
) -> anyhow::Result<Option<LaboratoryClinicalContext>> {
    let Some(patient_id) =
        artifact_patient_id(pool, facility_id, ProblemArtifactKind::LabOrder, order_id).await?
    else {
        return Ok(None);
    };
    let linked_problems =
        linked_problems_for_artifact(pool, facility_id, ProblemArtifactKind::LabOrder, order_id)
            .await?;

    Ok(Some(LaboratoryClinicalContext {
        order_id,
        patient_id,
        linked_problems,
    }))
}

pub async fn list_allergies(
    pool: &PgPool,
    facility_id: Uuid,
    patient_id: Uuid,
    cursor: Option<ClinicalCursor>,
    limit: i64,
) -> anyhow::Result<Vec<AllergyListItem>> {
    let mut query = patient_table_query(
        "patient_allergies",
        "substance, reaction, severity, status, created_at",
    );
    apply_patient_cursor(
        &mut query,
        facility_id,
        patient_id,
        "created_at",
        cursor,
        limit,
    );
    let rows = query.build_query_as::<AllergyRow>().fetch_all(pool).await?;
    rows.into_iter().map(allergy_from_row).collect()
}

pub async fn create_allergy(pool: &PgPool, allergy: NewAllergy) -> anyhow::Result<AllergyListItem> {
    let row = sqlx::query_as::<_, AllergyRow>(
        r#"
        INSERT INTO patient_allergies (
            id, facility_id, patient_id, substance, reaction, severity, status, created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id, patient_id, substance, reaction, severity, status, created_at
        "#,
    )
    .bind(allergy.id)
    .bind(allergy.facility_id)
    .bind(allergy.patient_id)
    .bind(allergy.substance)
    .bind(allergy.reaction)
    .bind(codec::encode(allergy.severity)?)
    .bind(codec::encode(AllergyStatus::Active)?)
    .bind(allergy.actor_user_id)
    .fetch_one(pool)
    .await?;
    allergy_from_row(row)
}

pub async fn get_allergy(
    pool: &PgPool,
    facility_id: Uuid,
    allergy_id: Uuid,
) -> anyhow::Result<Option<AllergyListItem>> {
    let row = sqlx::query_as::<_, AllergyRow>(
        r#"
        SELECT id, patient_id, substance, reaction, severity, status, created_at
        FROM patient_allergies
        WHERE facility_id = $1 AND id = $2
        "#,
    )
    .bind(facility_id)
    .bind(allergy_id)
    .fetch_optional(pool)
    .await?;
    row.map(allergy_from_row).transpose()
}

pub async fn update_allergy(
    pool: &PgPool,
    facility_id: Uuid,
    allergy_id: Uuid,
    update: UpdateAllergyRequest,
) -> anyhow::Result<Option<AllergyListItem>> {
    let severity = update.severity.map(codec::encode).transpose()?;
    let status = update.status.map(codec::encode).transpose()?;
    let row = sqlx::query_as::<_, AllergyRow>(
        r#"
        UPDATE patient_allergies
        SET substance = COALESCE($3, substance),
            reaction = COALESCE($4, reaction),
            severity = COALESCE($5, severity),
            status = COALESCE($6, status),
            updated_at = now()
        WHERE facility_id = $1 AND id = $2
        RETURNING id, patient_id, substance, reaction, severity, status, created_at
        "#,
    )
    .bind(facility_id)
    .bind(allergy_id)
    .bind(update.substance)
    .bind(update.reaction)
    .bind(severity)
    .bind(status)
    .fetch_optional(pool)
    .await?;
    row.map(allergy_from_row).transpose()
}

pub async fn deactivate_allergy(
    pool: &PgPool,
    facility_id: Uuid,
    allergy_id: Uuid,
) -> anyhow::Result<Option<AllergyListItem>> {
    update_allergy(
        pool,
        facility_id,
        allergy_id,
        UpdateAllergyRequest {
            substance: None,
            reaction: None,
            severity: None,
            status: Some(AllergyStatus::Inactive),
        },
    )
    .await
}

pub async fn list_prescriptions(
    pool: &PgPool,
    facility_id: Uuid,
    patient_id: Uuid,
    cursor: Option<ClinicalCursor>,
    limit: i64,
) -> anyhow::Result<Vec<PrescriptionListItem>> {
    let mut query = QueryBuilder::<Postgres>::new(
        r#"
        SELECT id, patient_id, encounter_id, visit_id, discharge_case_id, medication_name, dose, route, frequency, inventory_item_id, start_date, duration_days, first_dose_at, prn_policy, status, prescribed_at
        FROM prescriptions
        WHERE facility_id =
        "#,
    );
    query.push_bind(facility_id);
    query.push(" AND patient_id = ");
    query.push_bind(patient_id);
    if let Some(cursor) = cursor {
        query.push(" AND (prescribed_at, id) < (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }
    query.push(" ORDER BY prescribed_at DESC, id DESC LIMIT ");
    query.push_bind(limit);
    let rows = query
        .build_query_as::<PrescriptionRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter().map(prescription_from_row).collect()
}

pub async fn create_prescription(
    pool: &PgPool,
    prescription: NewPrescription,
) -> anyhow::Result<PrescriptionListItem> {
    create_prescription_with_prn_policy(pool, prescription, None).await
}

pub async fn create_prescription_with_prn_policy(
    pool: &PgPool,
    prescription: NewPrescription,
    policy: Option<PrnPolicyRequest>,
) -> anyhow::Result<PrescriptionListItem> {
    let mut transaction = pool.begin().await?;
    let result = insert_prescription_in_transaction(
        &mut transaction,
        prescription,
        policy,
        prescription_courses::PrescriptionDocumentation::default(),
        None,
        None,
    )
    .await?;
    transaction.commit().await?;
    Ok(result)
}

pub(crate) async fn insert_prescription_in_transaction(
    transaction: &mut Transaction<'_, Postgres>,
    prescription: NewPrescription,
    policy: Option<PrnPolicyRequest>,
    documentation: prescription_courses::PrescriptionDocumentation,
    inherited_prn_group: Option<Uuid>,
    scheduled_policy: Option<hms_domain::clinical::ScheduledStockPolicyRequest>,
) -> anyhow::Result<PrescriptionListItem> {
    let documentation = documentation.normalized()?;
    let policy = policy
        .map(|p| p.normalized().map_err(anyhow::Error::msg))
        .transpose()?;
    if policy.is_some() && !prescription.frequency.eq_ignore_ascii_case("prn") {
        anyhow::bail!("invalid_prn_policy");
    }
    let scheduled_policy = scheduled_policy
        .map(|p| {
            p.normalized()
                .map_err(|_| stock_basis::StockBasisError::InvalidPolicy)
        })
        .transpose()?;
    if scheduled_policy.is_some()
        && (policy.is_some()
            || prescription.frequency.trim().eq_ignore_ascii_case("prn")
            || prescription.inventory_item_id.is_none())
    {
        return Err(stock_basis::StockBasisError::InvalidPolicy.into());
    }
    let mut stock_unit = None;
    if let Some(item_id) = prescription.inventory_item_id {
        stock_unit = sqlx::query_scalar::<_, String>(
            "SELECT unit FROM inventory_items WHERE facility_id = $1 AND id = $2 AND is_active AND item_type IN ('medication', 'controlled_substance') AND (NOT $3 OR (NOT controlled AND item_type='medication')) FOR SHARE",
        ).bind(prescription.facility_id).bind(item_id).bind(policy.is_some()).fetch_optional(&mut **transaction).await?;
        if stock_unit.is_none() {
            anyhow::bail!("prescription_inventory_item_invalid");
        }
    }
    if policy
        .as_ref()
        .is_some_and(|policy| stock_unit.as_deref() != Some(policy.expected_stock_unit.as_str()))
    {
        anyhow::bail!("prn_stock_unit_changed");
    }
    let scheduled_policy = if let Some(limits) = scheduled_policy {
        Some(sqlx::types::Json(
            stock_basis::capture_policy(
                transaction,
                prescription.facility_id,
                prescription
                    .inventory_item_id
                    .ok_or(stock_basis::StockBasisError::InvalidPolicy)?,
                limits,
            )
            .await?,
        ))
    } else {
        None
    };
    let policy = policy
        .map(|limits| {
            stock_unit
                .map(|stock_unit| sqlx::types::Json(PrnPolicy::from_request(limits, stock_unit)))
                .ok_or_else(|| anyhow::anyhow!("invalid_prn_policy"))
        })
        .transpose()?;
    let prn_group = if prescription.frequency.trim().eq_ignore_ascii_case("prn") {
        if let Some(group) = inherited_prn_group {
            Some(group)
        } else {
            sqlx::query("INSERT INTO prescription_prn_safety_groups(id,facility_id,patient_id,root_prescription_id) VALUES($1,$2,$3,$1)")
                .bind(prescription.id).bind(prescription.facility_id).bind(prescription.patient_id).execute(&mut **transaction).await?;
            Some(prescription.id)
        }
    } else {
        inherited_prn_group
    };
    let row = sqlx::query_as::<_, PrescriptionRow>(
        r#"
        INSERT INTO prescriptions (
            id, facility_id, patient_id, encounter_id, visit_id, discharge_case_id, medication_name, dose, route, frequency, inventory_item_id, start_date, duration_days, first_dose_at, status, created_by_user_id, prn_policy, instructions, reason, prn_safety_group_id, scheduled_stock_policy
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
        RETURNING id, patient_id, encounter_id, visit_id, discharge_case_id, medication_name, dose, route, frequency, inventory_item_id, start_date, duration_days, first_dose_at, prn_policy, status, prescribed_at
        "#,
    )
    .bind(prescription.id)
    .bind(prescription.facility_id)
    .bind(prescription.patient_id)
    .bind(prescription.encounter_id)
    .bind(prescription.visit_id)
    .bind(prescription.discharge_case_id)
    .bind(prescription.medication_name)
    .bind(prescription.dose)
    .bind(prescription.route)
    .bind(prescription.frequency)
    .bind(prescription.inventory_item_id)
    .bind(prescription.start_date)
    .bind(prescription.duration_days)
    .bind(prescription.first_dose_at)
    .bind(codec::encode(PrescriptionStatus::Active)?)
    .bind(prescription.actor_user_id)
    .bind(policy)
    .bind(documentation.instructions)
    .bind(documentation.reason)
    .bind(prn_group)
    .bind(scheduled_policy)
    .fetch_one(&mut **transaction)
    .await?;
    prescription_from_row(row)
}

pub async fn get_prescription(
    pool: &PgPool,
    facility_id: Uuid,
    prescription_id: Uuid,
) -> anyhow::Result<Option<PrescriptionListItem>> {
    let row = sqlx::query_as::<_, PrescriptionRow>(
        r#"
        SELECT id, patient_id, encounter_id, visit_id, discharge_case_id, medication_name, dose, route, frequency, inventory_item_id, start_date, duration_days, first_dose_at, prn_policy, status, prescribed_at
        FROM prescriptions
        WHERE facility_id = $1 AND id = $2
        "#,
    )
    .bind(facility_id)
    .bind(prescription_id)
    .fetch_optional(pool)
    .await?;
    row.map(prescription_from_row).transpose()
}

pub async fn update_prescription(
    pool: &PgPool,
    facility_id: Uuid,
    prescription_id: Uuid,
    update: UpdatePrescriptionRequest,
) -> anyhow::Result<Option<PrescriptionListItem>> {
    let mut transaction = pool.begin().await?;
    let prescription = update_prescription_in_transaction(
        &mut transaction,
        facility_id,
        prescription_id,
        None,
        update,
    )
    .await?;
    transaction.commit().await?;
    Ok(prescription)
}

/// HTTP mutation entry point. The source lock precedes live identity and care
/// proof, and the final clock check includes audit/child reconciliation waits.
pub async fn update_prescription_authorized(
    pool: &PgPool,
    mut actor: medication_access::MedicationActor,
    prescription_id: Uuid,
    update: UpdatePrescriptionRequest,
) -> anyhow::Result<Option<PrescriptionListItem>> {
    let mut tx = pool.begin().await?;
    let Some(source) =
        lock_prescription(&mut tx, actor.identity.facility_id, prescription_id).await?
    else {
        return Ok(None);
    };
    medication_access::verify(
        &mut tx,
        &mut actor,
        &[
            hms_domain::deployment::FeatureKey::Patients,
            hms_domain::deployment::FeatureKey::Encounters,
        ],
    )
    .await?;
    medication_access::patient(&mut tx, &actor, source.patient_id).await?;
    let result = update_prescription_in_transaction(
        &mut tx,
        actor.identity.facility_id,
        prescription_id,
        Some(source.patient_id),
        update,
    )
    .await?;
    sqlx::query("INSERT INTO audit_events(id,facility_id,actor_user_id,request_id,event_type,resource_type,resource_id,metadata) VALUES($1,$2,$3,$4,'clinical.prescription.updated','prescription',$5,'{}'::jsonb)")
        .bind(Uuid::new_v4()).bind(actor.identity.facility_id).bind(actor.identity.user_id).bind(&actor.identity.request_id).bind(prescription_id).execute(&mut *tx).await?;
    medication_access::deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}

/// Locks the source before touching generated medication work. Every source-based
/// writer uses this order so a held/stopped prescription cannot race a dose write.
pub(crate) async fn lock_prescription(
    transaction: &mut Transaction<'_, Postgres>,
    facility_id: Uuid,
    prescription_id: Uuid,
) -> anyhow::Result<Option<PrescriptionListItem>> {
    let row = sqlx::query_as::<_, PrescriptionRow>(
        r#"
        SELECT id, patient_id, encounter_id, visit_id, discharge_case_id, medication_name,
               dose, route, frequency, inventory_item_id, start_date, duration_days,
               first_dose_at, prn_policy, status, prescribed_at
        FROM prescriptions WHERE facility_id = $1 AND id = $2 FOR UPDATE
        "#,
    )
    .bind(facility_id)
    .bind(prescription_id)
    .fetch_optional(&mut **transaction)
    .await?;
    row.map(prescription_from_row).transpose()
}

pub(crate) async fn update_prescription_in_transaction(
    transaction: &mut Transaction<'_, Postgres>,
    facility_id: Uuid,
    prescription_id: Uuid,
    patient_id: Option<Uuid>,
    update: UpdatePrescriptionRequest,
) -> anyhow::Result<Option<PrescriptionListItem>> {
    let Some(current) = lock_prescription(transaction, facility_id, prescription_id).await? else {
        return Ok(None);
    };
    if patient_id.is_some_and(|patient_id| patient_id != current.patient_id) {
        return Ok(None);
    }
    let _prn_group =
        prescription_courses::lock_prn_safety_group(transaction, facility_id, prescription_id)
            .await?;
    let has_course = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS (SELECT 1 FROM medication_courses WHERE facility_id = $1 AND prescription_id = $2) OR EXISTS(SELECT 1 FROM prescriptions WHERE facility_id=$1 AND id=$2 AND scheduled_stock_policy IS NOT NULL)",
    ).bind(facility_id).bind(prescription_id).fetch_one(&mut **transaction).await?;
    let regimen_changed = update
        .medication_name
        .as_ref()
        .is_some_and(|v| v != &current.medication_name)
        || update.dose.as_ref().is_some_and(|v| v != &current.dose)
        || update.route.as_ref().is_some_and(|v| v != &current.route)
        || update
            .frequency
            .as_ref()
            .is_some_and(|v| v != &current.frequency)
        || update
            .inventory_item_id
            .is_some_and(|v| Some(v) != current.inventory_item_id)
        || update
            .start_date
            .is_some_and(|v| Some(v) != current.start_date)
        || update
            .duration_days
            .is_some_and(|v| Some(v) != current.duration_days)
        || update
            .first_dose_at
            .is_some_and(|v| Some(v) != current.first_dose_at);
    if (has_course || current.prn_policy.is_some()) && regimen_changed {
        anyhow::bail!("prescription_regimen_locked");
    }
    if let Some(item_id) = update
        .inventory_item_id
        .filter(|item_id| Some(*item_id) != current.inventory_item_id)
    {
        let local_item = sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM inventory_items WHERE facility_id=$1 AND id=$2 AND is_active AND item_type IN ('medication','controlled_substance') FOR SHARE NOWAIT",
        )
        .bind(facility_id)
        .bind(item_id)
        .fetch_optional(&mut **transaction)
        .await.map_err(|e| if e.as_database_error().is_some_and(|d|d.code().as_deref()==Some("55P03")) {anyhow::Error::from(stock_basis::StockBasisError::ItemNotActionable)} else {e.into()})?;
        if local_item.is_none() {
            anyhow::bail!("prescription_inventory_item_invalid");
        }
    }
    let next_status = update.status.unwrap_or(current.status);
    if matches!(
        current.status,
        PrescriptionStatus::Stopped | PrescriptionStatus::Completed
    ) && (next_status != current.status || regimen_changed)
    {
        anyhow::bail!("prescription_course_closed");
    }
    let status = update.status.map(codec::encode).transpose()?;
    let row = sqlx::query_as::<_, PrescriptionRow>(
        r#"
        UPDATE prescriptions
        SET medication_name = COALESCE($3, medication_name),
            dose = COALESCE($4, dose),
            route = COALESCE($5, route),
            frequency = COALESCE($6, frequency),
            inventory_item_id = COALESCE($7, inventory_item_id),
            start_date = COALESCE($8, start_date),
            duration_days = COALESCE($9, duration_days),
            first_dose_at = COALESCE($10, first_dose_at),
            status = COALESCE($11, status),
            prn_policy = CASE WHEN $6 IS NOT NULL AND lower(trim($6)) <> 'prn' THEN NULL ELSE prn_policy END,
            updated_at = now()
        WHERE facility_id = $1 AND id = $2
        RETURNING id, patient_id, encounter_id, visit_id, discharge_case_id, medication_name, dose, route, frequency, inventory_item_id, start_date, duration_days, first_dose_at, prn_policy, status, prescribed_at
        "#,
    )
    .bind(facility_id)
    .bind(prescription_id)
    .bind(update.medication_name)
    .bind(update.dose)
    .bind(update.route)
    .bind(update.frequency)
    .bind(update.inventory_item_id)
    .bind(update.start_date)
    .bind(update.duration_days)
    .bind(update.first_dose_at)
    .bind(status)
    .fetch_optional(&mut **transaction)
    .await?;
    let prescription = row.map(prescription_from_row).transpose()?;
    if next_status != current.status {
        let status = codec::encode(next_status)?;
        // Course/fulfillment metadata and all pending dose state commit with the
        // source. Administered doses, dispensing evidence and stock stay intact.
        sqlx::query("UPDATE medication_courses SET status = $3, updated_at = now() WHERE facility_id = $1 AND prescription_id = $2 AND ($3 IN ('stopped', 'completed') OR status IN ('active', 'on_hold')) AND NOT EXISTS(SELECT 1 FROM medication_course_stops local_stop WHERE local_stop.facility_id=medication_courses.facility_id AND local_stop.medication_course_id=medication_courses.id)")
            .bind(facility_id).bind(prescription_id).bind(&status)
            .execute(&mut **transaction).await?;
        match next_status {
            PrescriptionStatus::OnHold => {
                sqlx::query("UPDATE medication_administrations SET status = 'held', prescription_held = true, updated_at = now() WHERE facility_id = $1 AND prescription_id = $2 AND status = 'scheduled' AND local_course_stop_id IS NULL")
                    .bind(facility_id).bind(prescription_id).execute(&mut **transaction).await?;
            }
            PrescriptionStatus::Active => {
                // Do not turn elapsed or independently held doses into due work.
                sqlx::query("UPDATE medication_administrations SET status = CASE WHEN scheduled_at > now() THEN 'scheduled' ELSE 'held' END, prescription_held = false, updated_at = now() WHERE facility_id = $1 AND prescription_id = $2 AND status = 'held' AND prescription_held AND local_course_stop_id IS NULL")
                    .bind(facility_id).bind(prescription_id).execute(&mut **transaction).await?;
                sqlx::query(
                    r#"
                    WITH remaining AS (
                        SELECT f.id, count(m.id)::integer AS pending_count
                        FROM pharmacy_fulfillments f
                        LEFT JOIN medication_administrations m
                          ON m.facility_id = f.facility_id AND m.pharmacy_fulfillment_id = f.id
                         AND m.status = 'scheduled' AND NOT m.is_dispensed
                        WHERE f.facility_id = $1 AND f.prescription_id = $2
                          AND f.status IN ('pending', 'partially_dispensed')
                          AND NOT EXISTS(SELECT 1 FROM medication_course_stops local_stop WHERE local_stop.facility_id=f.facility_id AND local_stop.medication_course_id=f.medication_course_id)
                        GROUP BY f.id
                    )
                    UPDATE pharmacy_fulfillments f
                    SET requested_dose_count = f.dispensed_dose_count + r.pending_count,
                        status = CASE WHEN r.pending_count = 0
                            THEN CASE WHEN f.dispensed_dose_count > 0 THEN 'dispensed' ELSE 'cancelled' END
                            WHEN f.dispensed_dose_count > 0 THEN 'partially_dispensed' ELSE 'pending' END,
                        updated_at = now()
                    FROM remaining r WHERE r.id = f.id
                    "#,
                )
                .bind(facility_id)
                .bind(prescription_id)
                .execute(&mut **transaction)
                .await?;
            }
            PrescriptionStatus::Stopped | PrescriptionStatus::Completed => {
                sqlx::query("UPDATE medication_administrations SET status = 'held', prescription_held = false, updated_at = now() WHERE facility_id = $1 AND prescription_id = $2 AND status IN ('scheduled', 'held') AND local_course_stop_id IS NULL")
                    .bind(facility_id).bind(prescription_id).execute(&mut **transaction).await?;
                sqlx::query("UPDATE pharmacy_fulfillments SET status = 'cancelled', updated_at = now() WHERE facility_id = $1 AND prescription_id = $2 AND status IN ('pending', 'partially_dispensed') AND NOT EXISTS(SELECT 1 FROM medication_course_stops local_stop WHERE local_stop.facility_id=pharmacy_fulfillments.facility_id AND local_stop.medication_course_id=pharmacy_fulfillments.medication_course_id)")
                    .bind(facility_id).bind(prescription_id).execute(&mut **transaction).await?;
            }
        }
    }
    Ok(prescription)
}

pub async fn list_chart_entries(
    pool: &PgPool,
    facility_id: Uuid,
    patient_id: Uuid,
    cursor: Option<ClinicalCursor>,
    limit: i64,
) -> anyhow::Result<Vec<ChartEntryListItem>> {
    let mut query = QueryBuilder::<Postgres>::new(
        r#"
        SELECT id, observation_round_id, patient_id, encounter_id, visit_id, entry_type, measured_at, value, unit
        FROM chart_entries
        WHERE facility_id =
        "#,
    );
    query.push_bind(facility_id);
    query.push(" AND patient_id = ");
    query.push_bind(patient_id);
    if let Some(cursor) = cursor {
        query.push(" AND (measured_at, id) < (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }
    query.push(" ORDER BY measured_at DESC, id DESC LIMIT ");
    query.push_bind(limit);
    let rows = query
        .build_query_as::<ChartEntryRow>()
        .fetch_all(pool)
        .await?;
    rows.into_iter().map(chart_entry_from_row).collect()
}

pub struct NewObservationRound {
    pub facility_id: Uuid,
    pub patient_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub visit_id: Option<Uuid>,
    pub measured_at: DateTime<Utc>,
    pub actor_user_id: Uuid,
    pub readings: Vec<hms_domain::clinical::ObservationReading>,
}

/// One server identity and one atomic statement for the entire submission.
/// No client can append a reading to an existing round.
pub async fn create_observation_round(
    pool: &PgPool,
    round: NewObservationRound,
) -> anyhow::Result<Vec<ChartEntryListItem>> {
    anyhow::ensure!(
        (1..=12).contains(&round.readings.len()),
        "Invalid round size"
    );
    let round_id = Uuid::new_v4();
    let mut query = QueryBuilder::<Postgres>::new(
        "INSERT INTO chart_entries
         (id, observation_round_id, facility_id, patient_id, encounter_id, visit_id,
          measured_at, created_by_user_id, entry_type, value, unit) ",
    );
    let readings = round
        .readings
        .into_iter()
        .map(|r| Ok((codec::encode(r.entry_type)?, r.value, r.unit)))
        .collect::<anyhow::Result<Vec<_>>>()?;
    query.push_values(readings, |mut row, (kind, value, unit)| {
        row.push_bind(Uuid::new_v4())
            .push_bind(round_id)
            .push_bind(round.facility_id)
            .push_bind(round.patient_id)
            .push_bind(round.encounter_id)
            .push_bind(round.visit_id)
            .push_bind(round.measured_at)
            .push_bind(round.actor_user_id)
            .push_bind(kind)
            .push_bind(value)
            .push_bind(unit);
    });
    query.push(
        " RETURNING id, observation_round_id, patient_id, encounter_id, visit_id,
                entry_type, measured_at, value, unit",
    );
    query
        .build_query_as::<ChartEntryRow>()
        .fetch_all(pool)
        .await?
        .into_iter()
        .map(chart_entry_from_row)
        .collect()
}

pub async fn create_chart_entry(
    pool: &PgPool,
    entry: NewChartEntry,
) -> anyhow::Result<ChartEntryListItem> {
    let row = sqlx::query_as::<_, ChartEntryRow>(
        r#"
        INSERT INTO chart_entries (
            id, facility_id, patient_id, encounter_id, visit_id, entry_type, measured_at, value, unit, created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING id, observation_round_id, patient_id, encounter_id, visit_id, entry_type, measured_at, value, unit
        "#,
    )
    .bind(entry.id)
    .bind(entry.facility_id)
    .bind(entry.patient_id)
    .bind(entry.encounter_id)
    .bind(entry.visit_id)
    .bind(codec::encode(entry.entry_type)?)
    .bind(entry.measured_at)
    .bind(entry.value)
    .bind(entry.unit)
    .bind(entry.actor_user_id)
    .fetch_one(pool)
    .await?;
    chart_entry_from_row(row)
}

pub async fn patient_chronicle_summary(
    pool: &PgPool,
    facility_id: Uuid,
    patient_id: Uuid,
    limit: i64,
) -> anyhow::Result<Option<PatientChronicleSummary>> {
    let Some(patient) = crate::patients::get_patient(pool, facility_id, patient_id).await? else {
        return Ok(None);
    };

    patient_chronicle_summary_for_patient(pool, patient, limit)
        .await
        .map(Some)
}

pub async fn patient_chronicle_summary_for_patient(
    pool: &PgPool,
    patient: PatientRecord,
    limit: i64,
) -> anyhow::Result<PatientChronicleSummary> {
    let limit = limit.clamp(1, 100);
    let sections = patient_chronicle_sections(pool, patient.facility_id, patient.id, limit).await?;

    Ok(PatientChronicleSummary {
        patient: PatientDetail::from(&patient),
        generated_at: Utc::now(),
        notes: decode_chronicle_section(sections.notes, "notes")?,
        problems: decode_chronicle_section(sections.problems, "problems")?,
        allergies: decode_chronicle_section(sections.allergies, "allergies")?,
        prescriptions: decode_chronicle_section(sections.prescriptions, "prescriptions")?,
        chart_entries: decode_chronicle_section(sections.chart_entries, "chart_entries")?,
    })
}

pub async fn patient_chronicle_startup_for_patient(
    pool: &PgPool,
    patient: &PatientRecord,
    summary_limit: i64,
    timeline_limit: i64,
    cursor: Option<ClinicalCursor>,
    filters: ChronicleTimelineFilters,
) -> anyhow::Result<PatientChronicleStartupRead> {
    let summary_limit = summary_limit.clamp(1, 20);
    let timeline_limit = timeline_limit.clamp(1, 101);
    let cursor_occurred_at = cursor.as_ref().map(|cursor| cursor.occurred_at);
    let cursor_id = cursor.as_ref().map(|cursor| cursor.id);
    let search_pattern = filters
        .search
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| format!("%{value}%"));

    let row = observe_db_query(
        "clinical.patient_chronicle.startup",
        sqlx::query_as::<_, ChronicleStartupRow>(CHRONICLE_STARTUP_SQL.as_str())
            .bind(patient.facility_id)
            .bind(patient.id)
            .bind(timeline_limit)
            .bind(cursor_occurred_at)
            .bind(cursor_id)
            .bind(filters.entry_type)
            .bind(search_pattern)
            .bind(filters.encounter_id)
            .bind(filters.include_note_previews)
            .bind(filters.include_unverified_lab_values)
            .bind(summary_limit)
            .fetch_one(pool),
    )
    .await?;

    Ok(PatientChronicleStartupRead {
        active_encounter: decode_optional_chronicle_value(
            row.active_encounter,
            "active_encounter",
        )?,
        active_admission: decode_optional_chronicle_value(
            row.active_admission,
            "active_admission",
        )?,
        encounters: decode_chronicle_section(row.encounters, "encounters")?,
        care_team: decode_chronicle_section(row.care_team, "care_team")?,
        notes: decode_chronicle_section(row.notes, "notes")?,
        problems: decode_chronicle_section(row.problems, "problems")?,
        allergies: decode_chronicle_section(row.allergies, "allergies")?,
        prescriptions: decode_chronicle_section(row.prescriptions, "prescriptions")?,
        active_medications: decode_chronicle_section(row.active_medications, "active_medications")?,
        chart_entries: decode_chronicle_section(row.chart_entries, "chart_entries")?,
        lab_results: decode_chronicle_section(row.lab_results, "lab_results")?,
        timeline_entries: decode_chronicle_section(row.timeline_entries, "timeline_entries")?,
    })
}

pub async fn patient_chronicle_timeline(
    pool: &PgPool,
    facility_id: Uuid,
    patient_id: Uuid,
    cursor: Option<ClinicalCursor>,
    limit: i64,
    filters: ChronicleTimelineFilters,
) -> anyhow::Result<Vec<ChronicleTimelineEntryRead>> {
    let limit = limit.clamp(1, 101);
    let cursor_occurred_at = cursor.as_ref().map(|cursor| cursor.occurred_at);
    let cursor_id = cursor.as_ref().map(|cursor| cursor.id);
    let search_pattern = filters
        .search
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| format!("%{value}%"));

    let rows = observe_db_query(
        "clinical.patient_chronicle.timeline",
        sqlx::query_as::<_, ChronicleTimelineEntryRead>(CHRONICLE_TIMELINE_SQL.as_str())
            .bind(facility_id)
            .bind(patient_id)
            .bind(limit)
            .bind(cursor_occurred_at)
            .bind(cursor_id)
            .bind(filters.entry_type)
            .bind(search_pattern)
            .bind(filters.encounter_id)
            .bind(filters.include_note_previews)
            .bind(filters.include_unverified_lab_values)
            .fetch_all(pool),
    )
    .await?;

    Ok(rows)
}

async fn patient_chronicle_sections(
    pool: &PgPool,
    facility_id: Uuid,
    patient_id: Uuid,
    limit: i64,
) -> anyhow::Result<ChronicleSectionsRow> {
    let row = observe_db_query(
        "clinical.patient_chronicle.sections",
        sqlx::query_as::<_, ChronicleSectionsRow>(
            r#"
            SELECT
              COALESCE((
                SELECT jsonb_agg(to_jsonb(notes) ORDER BY notes.updated_at DESC, notes.id DESC)
                FROM (
                  SELECT id, patient_id, encounter_id, note_type, title, status, version, updated_at
                  FROM clinical_notes
                  WHERE facility_id = $1 AND patient_id = $2
                  ORDER BY updated_at DESC, id DESC
                  LIMIT $3
                ) notes
              ), '[]'::jsonb) AS notes,
              COALESCE((
                SELECT jsonb_agg(to_jsonb(problems) ORDER BY problems.created_at DESC, problems.id DESC)
                FROM (
                  SELECT id, patient_id, label, status, onset_date, created_at
                  FROM patient_problems
                  WHERE facility_id = $1 AND patient_id = $2
                  ORDER BY created_at DESC, id DESC
                  LIMIT $3
                ) problems
              ), '[]'::jsonb) AS problems,
              COALESCE((
                SELECT jsonb_agg(to_jsonb(allergies) ORDER BY allergies.created_at DESC, allergies.id DESC)
                FROM (
                  SELECT id, patient_id, substance, reaction, severity, status, created_at
                  FROM patient_allergies
                  WHERE facility_id = $1 AND patient_id = $2
                  ORDER BY created_at DESC, id DESC
                  LIMIT $3
                ) allergies
              ), '[]'::jsonb) AS allergies,
              COALESCE((
                SELECT jsonb_agg(to_jsonb(prescriptions) ORDER BY prescriptions.prescribed_at DESC, prescriptions.id DESC)
                FROM (
                  SELECT id, patient_id, medication_name, dose, route, frequency, inventory_item_id, start_date, duration_days, first_dose_at, prn_policy, status, prescribed_at
                  FROM prescriptions
                  WHERE facility_id = $1 AND patient_id = $2
                  ORDER BY prescribed_at DESC, id DESC
                  LIMIT $3
                ) prescriptions
              ), '[]'::jsonb) AS prescriptions,
              COALESCE((
                SELECT jsonb_agg(to_jsonb(chart_entries) ORDER BY chart_entries.measured_at DESC, chart_entries.id DESC)
                FROM (
                  SELECT id, observation_round_id, patient_id, encounter_id, visit_id, entry_type, measured_at, value, unit
                  FROM chart_entries
                  WHERE facility_id = $1 AND patient_id = $2
                  ORDER BY measured_at DESC, id DESC
                  LIMIT $3
                ) chart_entries
              ), '[]'::jsonb) AS chart_entries
            "#,
        )
        .bind(facility_id)
        .bind(patient_id)
        .bind(limit)
        .fetch_one(pool),
    )
    .await?;
    Ok(row)
}

// Startup and subsequent pages must agree on round ownership and visit scope.
const CHRONICLE_WARD_ROUND_TIMELINE: &str = r#"
SELECT r.id AS entry_id,
       'ward_round' AS entry_type,
       'ward_round' AS entry_category,
       r.signed_at AS occurred_at,
       e.id AS encounter_id,
       v.id AS visit_id,
       'Ward Round' AS title,
       concat_ws(' · ', 'signed', count(action.id)::text || ' actions') AS summary,
       jsonb_build_object(
         'status', r.status,
         'version', r.version,
         'action_counts', jsonb_build_object(
           'prescriptions', count(action.id) FILTER (WHERE action.action_type = 'prescription'),
           'lab_orders', count(action.id) FILTER (WHERE action.action_type = 'lab_order'),
           'nursing_tasks', count(action.id) FILTER (WHERE action.action_type = 'nursing_task'),
           'discharge_requests', count(action.id) FILTER (WHERE action.action_type = 'discharge_request')
         ),
         'created_artifacts', COALESCE((
           SELECT jsonb_agg(
             jsonb_build_object(
               'resource_type', links.resource_type,
               'resource_id', links.resource_id,
               'title', links.title
             )
             ORDER BY links.created_at ASC, links.id ASC
           )
           FROM ward_round_artifact_links links
           WHERE links.ward_round_id = r.id AND links.facility_id = r.facility_id
             AND links.patient_id = r.patient_id AND links.admission_case_id = r.admission_case_id
         ), '[]'::jsonb)
       ) AS data
FROM ward_rounds r
JOIN admission_cases a ON a.id = r.admission_case_id AND a.facility_id = r.facility_id
 AND a.patient_id = r.patient_id
LEFT JOIN encounters e ON e.id = a.encounter_id AND e.facility_id = a.facility_id
 AND e.patient_id = a.patient_id AND e.visit_id IS NOT DISTINCT FROM a.visit_id
LEFT JOIN visits v ON v.id = a.visit_id AND v.facility_id = a.facility_id AND v.patient_id = a.patient_id
LEFT JOIN ward_round_actions action ON action.ward_round_id = r.id AND action.facility_id = r.facility_id
 AND action.patient_id = r.patient_id AND action.admission_case_id = r.admission_case_id
WHERE r.facility_id = $1 AND r.patient_id = $2 AND r.status = 'committed' AND r.signed_at IS NOT NULL
  AND (a.encounter_id IS NULL OR e.id IS NOT NULL)
  AND (a.visit_id IS NULL OR v.id IS NOT NULL)
GROUP BY r.id, e.id, v.id
"#;

// Both reads bind the same ten timeline parameters. Startup adds only its
// independent summary limit, so filters, cursor and projection cannot diverge.
static CHRONICLE_STARTUP_SQL: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
    crate::laboratory::ordered_definition::render(
        r#"
WITH active_admission AS (
  SELECT admission_cases.id AS admission_id,
         CASE WHEN admission_cases.visit_id IS NULL OR v.id IS NOT NULL THEN e.id END AS encounter_id,
         admission_cases.placement_revision,
         admission_cases.patient_id,
         admission_cases.ward_id,
         wards.name AS ward_name,
         admission_cases.bed_id,
         beds.bed_code,
         admission_cases.status,
         admission_cases.admitted_at,
         admission_cases.discharged_at
  FROM admission_cases
  JOIN wards
    ON wards.id = admission_cases.ward_id
   AND wards.facility_id = admission_cases.facility_id
  LEFT JOIN beds
    ON beds.id = admission_cases.bed_id
   AND beds.facility_id = admission_cases.facility_id
   AND beds.ward_id = admission_cases.ward_id
  LEFT JOIN encounters e ON e.id=admission_cases.encounter_id AND e.facility_id=admission_cases.facility_id
   AND e.patient_id=admission_cases.patient_id AND e.visit_id IS NOT DISTINCT FROM admission_cases.visit_id
  LEFT JOIN visits v ON v.id=admission_cases.visit_id AND v.facility_id=admission_cases.facility_id
   AND v.patient_id=admission_cases.patient_id
  WHERE admission_cases.facility_id = $1
    AND admission_cases.patient_id = $2
    AND admission_cases.status IN ('admitted', 'discharge_pending')
  ORDER BY admission_cases.admitted_at DESC, admission_cases.id DESC
  LIMIT 1
),
-- Long admissions can overlap many more recent encounters. Retain the
-- explicitly linked admission inside the bounded picker, even in that case.
encounter_choices AS MATERIALIZED (
  SELECT * FROM (
    (SELECT id,patient_id,visit_id,encounter_type,status,started_at,ended_at
     FROM encounters WHERE facility_id=$1 AND patient_id=$2
     ORDER BY started_at DESC,id DESC LIMIT 50)
    UNION
    SELECT id,patient_id,visit_id,encounter_type,status,started_at,ended_at
    FROM encounters WHERE facility_id=$1 AND patient_id=$2
      AND id = (SELECT encounter_id FROM active_admission)
  ) choices
  ORDER BY (id = (SELECT encounter_id FROM active_admission)) DESC, started_at DESC,id DESC
  LIMIT 50
),
patient_encounters AS (
  SELECT e.*, linked.admission, linked.admission_link_ambiguous
  FROM encounter_choices e
  LEFT JOIN LATERAL (
    SELECT CASE WHEN count(*)=1 THEN (jsonb_agg(to_jsonb(exact_case)))->0 ELSE NULL END AS admission,
           count(*)>1 AS admission_link_ambiguous
    FROM (
      SELECT a.id AS admission_id,a.encounter_id,a.patient_id,a.placement_revision,
             a.ward_id,w.name AS ward_name,a.bed_id,b.bed_code,a.status,
             CASE WHEN a.status IN ('admitted','discharge_pending','discharged')
                  THEN a.admitted_at ELSE NULL END AS admitted_at,a.discharged_at
      FROM admission_cases a
      JOIN wards w ON w.id=a.ward_id AND w.facility_id=a.facility_id
      LEFT JOIN beds b ON b.id=a.bed_id AND b.facility_id=a.facility_id AND b.ward_id=a.ward_id
      LEFT JOIN visits v ON v.id=a.visit_id AND v.facility_id=a.facility_id AND v.patient_id=a.patient_id
      WHERE a.facility_id=$1 AND a.patient_id=$2 AND a.encounter_id=e.id
        AND a.visit_id IS NOT DISTINCT FROM e.visit_id
        AND (a.visit_id IS NULL OR v.id IS NOT NULL)
      ORDER BY a.admitted_at DESC,a.id DESC LIMIT 2
    ) exact_case
  ) linked ON true
),
active_encounter AS (
  SELECT * FROM patient_encounters WHERE status='in_progress'
  ORDER BY (id = (SELECT encounter_id FROM active_admission)) DESC, started_at DESC,id DESC LIMIT 1
),
care_team AS (
  SELECT assignments.id AS assignment_id,
         assignments.encounter_id,
         assignments.user_id,
         users.display_name,
         assignments.role,
         assignments.is_active,
         assignments.created_at
  FROM encounter_care_team_assignments assignments
  JOIN active_encounter ON active_encounter.id = assignments.encounter_id
  JOIN users ON users.id = assignments.user_id AND users.facility_id = $1 AND users.is_active
  WHERE assignments.is_active = TRUE
  ORDER BY assignments.created_at ASC, assignments.id ASC
  LIMIT 10
),
timeline_entries AS (
  @chronicle_timeline@
)
SELECT
  COALESCE((SELECT to_jsonb(active_encounter) FROM active_encounter), 'null'::jsonb) AS active_encounter,
  COALESCE((SELECT to_jsonb(active_admission) FROM active_admission), 'null'::jsonb) AS active_admission,
  COALESCE((
    SELECT jsonb_agg(to_jsonb(patient_encounters) ORDER BY patient_encounters.started_at DESC, patient_encounters.id DESC)
    FROM patient_encounters
  ), '[]'::jsonb) AS encounters,
  COALESCE((
    SELECT jsonb_agg(to_jsonb(care_team) ORDER BY care_team.created_at ASC, care_team.assignment_id ASC)
    FROM care_team
  ), '[]'::jsonb) AS care_team,
  COALESCE((
    SELECT jsonb_agg(to_jsonb(notes) ORDER BY notes.updated_at DESC, notes.id DESC)
    FROM (
      SELECT id, patient_id, encounter_id, note_type, title, status, version, updated_at
      FROM clinical_notes
      WHERE facility_id = $1 AND patient_id = $2
      ORDER BY updated_at DESC, id DESC
      LIMIT $11
    ) notes
  ), '[]'::jsonb) AS notes,
  COALESCE((
    SELECT jsonb_agg(to_jsonb(problems) ORDER BY problems.created_at DESC, problems.id DESC)
    FROM (
      SELECT id, patient_id, label, status, onset_date, created_at
      FROM patient_problems
      WHERE facility_id = $1 AND patient_id = $2
      ORDER BY created_at DESC, id DESC
      LIMIT $11
    ) problems
  ), '[]'::jsonb) AS problems,
  COALESCE((
    SELECT jsonb_agg(to_jsonb(allergies) ORDER BY allergies.created_at DESC, allergies.id DESC)
    FROM (
      SELECT id, patient_id, substance, reaction, severity, status, created_at
      FROM patient_allergies
      WHERE facility_id = $1 AND patient_id = $2
      ORDER BY created_at DESC, id DESC
      LIMIT $11
    ) allergies
  ), '[]'::jsonb) AS allergies,
  COALESCE((
    SELECT jsonb_agg(to_jsonb(prescriptions) ORDER BY prescriptions.prescribed_at DESC, prescriptions.id DESC)
    FROM (
      SELECT id, patient_id, medication_name, dose, route, frequency, inventory_item_id, start_date, duration_days, first_dose_at, prn_policy, status, prescribed_at
      FROM prescriptions
      WHERE facility_id = $1 AND patient_id = $2
      ORDER BY prescribed_at DESC, id DESC
      LIMIT $11
    ) prescriptions
  ), '[]'::jsonb) AS prescriptions,
  -- Filter before limiting so recent historical orders cannot displace older
  -- active treatment. Held orders remain available in prescriptions/timeline.
  COALESCE((
    SELECT jsonb_agg(to_jsonb(active_medications) ORDER BY active_medications.possible_overlap DESC, active_medications.prescribed_at DESC, active_medications.id ASC)
    FROM (
      -- Compare half-open courses across doses/routes of the same named
      -- drug. Missing durations are open-ended, never evidence of duplication.
      WITH active AS (
        SELECT id, patient_id, encounter_id, visit_id, discharge_case_id,
               medication_name, dose, route, frequency, inventory_item_id,
               start_date, duration_days, first_dose_at, prn_policy, status, prescribed_at,
               lower(trim(medication_name)) AS drug,
               coalesce(start_date, (first_dose_at AT TIME ZONE 'UTC')::date,
                        (prescribed_at AT TIME ZONE 'UTC')::date) AS begins
        FROM prescriptions
        WHERE facility_id = $1 AND patient_id = $2 AND status = 'active'
      ), courses AS (
        SELECT *, coalesce(begins + duration_days, 'infinity'::date) AS ends
        FROM active
      ), checked AS (
        SELECT *, coalesce(max(ends) OVER (by_drug ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) > begins
                       OR lead(begins) OVER by_drug < ends, false) AS overlaps_course
        FROM courses WINDOW by_drug AS (PARTITION BY drug ORDER BY begins, id)
      ), ranked AS (
        SELECT *, count(*) OVER regimen AS order_count,
               bool_or(overlaps_course) OVER regimen AS possible_overlap,
               row_number() OVER (regimen ORDER BY prescribed_at DESC, id) AS position
        FROM checked
        WINDOW regimen AS (PARTITION BY drug, inventory_item_id, trim(dose), trim(route), trim(frequency), prn_policy)
      )
      SELECT id, patient_id, encounter_id, visit_id, discharge_case_id,
             medication_name, dose, route, frequency, inventory_item_id,
             start_date, duration_days, first_dose_at, prn_policy, status, prescribed_at,
             order_count, possible_overlap, count(*) OVER () AS regimen_total
      FROM ranked WHERE position = 1
      ORDER BY possible_overlap DESC, prescribed_at DESC, id ASC
      LIMIT $11
    ) active_medications
  ), '[]'::jsonb) AS active_medications,
  COALESCE((
    SELECT jsonb_agg(to_jsonb(chart_entries) ORDER BY chart_entries.measured_at DESC, chart_entries.id DESC)
    FROM (
      -- One bounded index seek per supported type in the same startup query.
      -- A frequent measurement must not displace another observation.
      SELECT reading.*
      FROM (VALUES ('pulse', true), ('oxygen_saturation', true), ('blood_pressure', true),
                   ('temperature', true), ('respiratory_rate', true), ('weight', false),
                   ('height', false), ('pain_score', false), ('blood_glucose', false),
                   ('oxygen_support', false), ('oxygen_flow', false), ('news2', false)) kinds(kind, trend)
      CROSS JOIN LATERAL (
        SELECT id, observation_round_id, patient_id, encounter_id, visit_id, entry_type, measured_at, value, unit
        FROM chart_entries
        WHERE facility_id = $1 AND patient_id = $2 AND entry_type = kinds.kind
        ORDER BY measured_at DESC, id DESC
        LIMIT CASE WHEN kinds.trend THEN LEAST($11, 5) ELSE 1 END
      ) reading
    ) chart_entries
  ), '[]'::jsonb) AS chart_entries,
  COALESCE((
    SELECT jsonb_agg(to_jsonb(labs) ORDER BY labs.is_critical DESC, COALESCE(labs.verified_at, labs.entered_at) DESC, labs.id DESC)
    FROM (
      -- Rank only results visible to this caller. Join definitions after
      -- selecting the latest investigations and four earlier observations.
      WITH ranked AS (
        SELECT id, test_id, coalesce(verified_at, entered_at) AS reported, is_critical,
               row_number() OVER (PARTITION BY test_id ORDER BY coalesce(verified_at, entered_at) DESC, id DESC) AS pos
        FROM lab_results
        WHERE facility_id = $1 AND patient_id = $2
          AND ($10::boolean OR (status IN ('verified','corrected') AND verified_at IS NOT NULL))
      ), latest AS (
        SELECT test_id, count(*) OVER () AS investigation_total
        FROM ranked WHERE pos = 1
        ORDER BY is_critical DESC, reported DESC, id DESC LIMIT $11
      ), observations AS (
      SELECT ranked.pos, latest.investigation_total, lab_results.is_critical,
             CASE WHEN ranked.pos = 1 THEN snapshot_order.selected_panels END AS selection,
             lab_results.id,
             lab_results.order_id,
             lab_results.specimen_id,
             lab_results.patient_id,
             patients.patient_code,
             lab_results.test_id,
             @definition_name@ AS test_name,
             @ordered_definition@ AS ordered_definition,
             lab_results.value,
             lab_results.unit,
             lab_results.status,
             lab_results.entered_at,
             lab_results.verified_at
      FROM latest JOIN ranked USING (test_id)
      JOIN lab_results ON lab_results.id = ranked.id
      JOIN patients
        ON patients.id = lab_results.patient_id
       AND patients.facility_id = lab_results.facility_id
      INNER JOIN lab_orders snapshot_order ON snapshot_order.id = lab_results.order_id
        AND snapshot_order.facility_id = lab_results.facility_id AND snapshot_order.patient_id = lab_results.patient_id
      LEFT JOIN lab_order_tests ordered_binding ON ordered_binding.order_id = snapshot_order.id
        AND ordered_binding.test_id = lab_results.test_id
      LEFT JOIN lab_tests
        ON lab_tests.id = lab_results.test_id
       AND lab_tests.facility_id = lab_results.facility_id
      WHERE ranked.pos <= 5 AND lab_results.facility_id = $1 AND lab_results.patient_id = $2
      ), series AS (
        SELECT *, jsonb_agg(jsonb_build_object(
            'value', value, 'unit', unit, 'status', status, 'is_critical', is_critical,
            'entered_at', entered_at, 'verified_at', verified_at, 'ordered_definition', ordered_definition
        )) OVER (PARTITION BY test_id ORDER BY pos ROWS BETWEEN 1 FOLLOWING AND 4 FOLLOWING) AS history
        FROM observations
      )
      SELECT id, order_id, specimen_id, patient_id, patient_code, test_id, test_name,
             ordered_definition, value, unit, status, entered_at, verified_at, is_critical,
             investigation_total, coalesce(history, '[]'::jsonb) AS previous,
             coalesce((
               SELECT jsonb_agg(jsonb_build_object('id', panel->'id', 'name', panel->'name') ORDER BY panel->>'id')
               FROM jsonb_array_elements_text(selection->'test_ids') WITH ORDINALITY t(test, idx)
               CROSS JOIN jsonb_array_elements(selection->'panels') panel
               WHERE t.test = series.test_id::text
                 AND substr(panel->>'member_bits', t.idx::int, 1) = '1'
             ), '[]'::jsonb) AS panels
      FROM series WHERE pos = 1
    ) labs
  ), '[]'::jsonb) AS lab_results,
  COALESCE((
    SELECT jsonb_agg(to_jsonb(timeline_entries) ORDER BY timeline_entries.occurred_at DESC, timeline_entries.entry_id DESC)
    FROM timeline_entries
  ), '[]'::jsonb) AS timeline_entries
"#,
    )
    .replace("@chronicle_timeline@", CHRONICLE_TIMELINE_SQL.as_str())
});

static CHRONICLE_TIMELINE_SQL: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
    crate::laboratory::ordered_definition::render(
        r#"
WITH selected_encounter AS (
  SELECT id, visit_id, started_at, ended_at
  FROM encounters
  WHERE facility_id = $1 AND patient_id = $2 AND id = $8::uuid
),
page AS MATERIALIZED (
SELECT entries.entry_id,
       entries.entry_type,
       entries.occurred_at,
       entries.encounter_id,
       entries.title,
       entries.summary,
       entries.data
FROM (
  SELECT clinical_notes.id AS entry_id,
         CASE
           WHEN clinical_notes.note_type IN (
             'doctor_note',
             'nursing_note',
             'allied_health_note'
           )
           THEN clinical_notes.note_type
           ELSE 'doctor_note'
         END AS entry_type,
         'note' AS entry_category,
         clinical_notes.created_at AS occurred_at,
         clinical_notes.encounter_id,
         NULL::uuid AS visit_id,
         clinical_notes.title,
         concat_ws(' · ', clinical_notes.note_type, clinical_notes.status) AS summary,
         jsonb_build_object(
           'note_id', clinical_notes.id,
           'patient_id', clinical_notes.patient_id,
           'note_type', clinical_notes.note_type,
           'status', clinical_notes.status,
           'version', clinical_notes.version
         ) AS data
  FROM clinical_notes
  WHERE clinical_notes.facility_id = $1
    AND clinical_notes.patient_id = $2

  UNION ALL

  -- Immutable version one is the note itself. Later versions are separate
  -- events, never a change to the original timestamp or cursor identity.
  SELECT revision.id AS entry_id,
         'note_amendment' AS entry_type,
         'note' AS entry_category,
         revision.created_at AS occurred_at,
         note.encounter_id,
         NULL::uuid AS visit_id,
         note.title,
         'Amended · v' || revision.version AS summary,
         jsonb_build_object(
           'note_id', note.id,
           'patient_id', note.patient_id,
           'note_type', note.note_type,
           'original_at', note.created_at,
           'version', revision.version
         ) AS data
  FROM clinical_notes note
  JOIN clinical_note_versions revision
    ON revision.facility_id = note.facility_id AND revision.note_id = note.id
   AND revision.version > 1
  WHERE note.facility_id = $1 AND note.patient_id = $2

  UNION ALL

  SELECT prescriptions.id AS entry_id,
         'prescription' AS entry_type,
         'prescription' AS entry_category,
         prescriptions.prescribed_at AS occurred_at,
         prescriptions.encounter_id AS encounter_id,
         prescriptions.visit_id AS visit_id,
         prescriptions.medication_name AS title,
         concat_ws(' ', prescriptions.dose, prescriptions.frequency, prescriptions.status) AS summary,
         jsonb_build_object(
           'medication_name', prescriptions.medication_name,
           'dose', prescriptions.dose,
           'dosage', prescriptions.dose,
           'route', prescriptions.route,
           'frequency', prescriptions.frequency,
           'frequency_display', prescriptions.frequency,
           'status', prescriptions.status
         ) AS data
  FROM prescriptions
  WHERE prescriptions.facility_id = $1
    AND prescriptions.patient_id = $2

  UNION ALL

  SELECT chart_entries.id AS entry_id,
         'vitals' AS entry_type,
         'vitals' AS entry_category,
         chart_entries.measured_at AS occurred_at,
         chart_entries.encounter_id AS encounter_id,
         chart_entries.visit_id AS visit_id,
         chart_entries.entry_type AS title,
         concat_ws(' ', chart_entries.value, chart_entries.unit) AS summary,
         jsonb_build_object(
           'entry_type', chart_entries.entry_type,
           'observation_round_id', chart_entries.observation_round_id,
           'value', chart_entries.value,
           'unit', chart_entries.unit
         ) || CASE chart_entries.entry_type
           WHEN 'temperature' THEN jsonb_build_object('temperature', chart_entries.value)
           WHEN 'pulse' THEN jsonb_build_object('heart_rate', chart_entries.value)
           WHEN 'respiratory_rate' THEN jsonb_build_object('respiratory_rate', chart_entries.value)
           WHEN 'blood_pressure' THEN jsonb_build_object('blood_pressure', chart_entries.value)
           WHEN 'oxygen_saturation' THEN jsonb_build_object('oxygen_saturation', chart_entries.value, 'spo2', chart_entries.value)
           WHEN 'weight' THEN jsonb_build_object('weight', chart_entries.value)
           ELSE '{}'::jsonb
         END AS data
  FROM chart_entries
  WHERE chart_entries.facility_id = $1
    AND chart_entries.patient_id = $2

  UNION ALL

  SELECT lab_results.id AS entry_id,
         'lab_result' AS entry_type,
         'lab_result' AS entry_category,
         COALESCE(release.reported_at, lab_results.entered_at) AS occurred_at,
         lab_orders.encounter_id,
         lab_orders.visit_id,
         @definition_name@ AS title,
         CASE WHEN $10::boolean OR release.reported_at IS NOT NULL
           THEN concat_ws(' ', lab_results.value, lab_results.unit, lab_results.status)
           ELSE 'Awaiting verification' END AS summary,
         jsonb_build_object(
           'order_id', lab_results.order_id,
           'specimen_id', lab_results.specimen_id,
           'specimen_type', specimen.specimen_type,
           'test_id', lab_results.test_id,
           'test_name', @definition_name@,
           'ordered_definition', @ordered_definition@,
           'status', lab_results.status,
           'ordered_at', lab_orders.ordered_at,
           'collected_at', specimen.collected_at,
           'entered_at', lab_results.entered_at,
           'verified_at', lab_results.verified_at,
           'reported_at', release.reported_at
         ) || CASE WHEN $10::boolean OR release.reported_at IS NOT NULL
           THEN jsonb_build_object('value', lab_results.value, 'unit', lab_results.unit,
                                  'is_critical', lab_results.is_critical)
           ELSE '{}'::jsonb END AS data
  FROM lab_results
  JOIN lab_orders
    ON lab_orders.id = lab_results.order_id
   AND lab_orders.facility_id = lab_results.facility_id
   AND lab_orders.patient_id = lab_results.patient_id
  LEFT JOIN lab_specimens specimen
    ON specimen.id = lab_results.specimen_id AND specimen.order_id = lab_orders.id
   AND specimen.facility_id = lab_orders.facility_id AND specimen.patient_id = lab_orders.patient_id
  LEFT JOIN lab_order_tests ordered_binding
    ON ordered_binding.order_id = lab_orders.id AND ordered_binding.test_id = lab_results.test_id
  LEFT JOIN lab_tests
    ON lab_tests.id = lab_results.test_id AND lab_tests.facility_id = lab_results.facility_id
  CROSS JOIN LATERAL (
    SELECT CASE WHEN lab_results.status IN ('verified','corrected')
                THEN lab_results.verified_at END AS reported_at
  ) release
  WHERE lab_results.facility_id = $1 AND lab_results.patient_id = $2

  UNION ALL

  -- The binding has a composite key. Keep one deterministic event per pending
  -- test, without guessing which specimen will eventually carry its result.
  SELECT md5('chronicle:lab_order:' || lab_orders.id || ':' || ordered_binding.test_id)::uuid AS entry_id,
         'lab_order' AS entry_type,
         'lab_result' AS entry_category,
         lab_orders.ordered_at AS occurred_at,
         lab_orders.encounter_id,
         lab_orders.visit_id,
         @definition_name@ AS title,
         'Pending' AS summary,
         jsonb_build_object(
           'order_id', lab_orders.id,
           'test_id', ordered_binding.test_id,
           'test_name', @definition_name@,
           'ordered_definition', @ordered_definition@,
           'status', 'pending',
           'ordered_at', lab_orders.ordered_at
         ) AS data
  FROM lab_orders
  JOIN lab_order_tests ordered_binding ON ordered_binding.order_id = lab_orders.id
  JOIN lab_tests ON lab_tests.id = ordered_binding.test_id AND lab_tests.facility_id = lab_orders.facility_id
  WHERE lab_orders.facility_id = $1 AND lab_orders.patient_id = $2
    AND lab_orders.status NOT IN ('cancelled','verified')
    AND NOT EXISTS (
      SELECT 1 FROM lab_results r
      WHERE r.facility_id = $1 AND r.patient_id = $2
        AND r.order_id = lab_orders.id AND r.test_id = ordered_binding.test_id
    )

  UNION ALL

  SELECT patient_problems.id AS entry_id,
         'problem' AS entry_type,
         'problem' AS entry_category,
         patient_problems.created_at AS occurred_at,
         NULL::uuid AS encounter_id,
         NULL::uuid AS visit_id,
         patient_problems.label AS title,
         patient_problems.status AS summary,
         jsonb_build_object(
           'label', patient_problems.label,
           'status', patient_problems.status,
           'onset_date', patient_problems.onset_date
         ) AS data
  FROM patient_problems
  WHERE patient_problems.facility_id = $1
    AND patient_problems.patient_id = $2

  UNION ALL

  SELECT patient_allergies.id AS entry_id,
         'allergy' AS entry_type,
         'allergy' AS entry_category,
         patient_allergies.created_at AS occurred_at,
         NULL::uuid AS encounter_id,
         NULL::uuid AS visit_id,
         patient_allergies.substance AS title,
         concat_ws(' · ', patient_allergies.severity, patient_allergies.status) AS summary,
         jsonb_build_object(
           'substance', patient_allergies.substance,
           'reaction', patient_allergies.reaction,
           'severity', patient_allergies.severity,
           'status', patient_allergies.status
         ) AS data
  FROM patient_allergies
  WHERE patient_allergies.facility_id = $1
    AND patient_allergies.patient_id = $2

  UNION ALL

  @ward_round_timeline@
) entries
WHERE ($4::timestamptz IS NULL OR (entries.occurred_at, entries.entry_id) < ($4::timestamptz, $5::uuid))
  AND ($6::text IS NULL OR entries.entry_category = $6)
  AND ($7::text IS NULL OR entries.title ILIKE $7 OR entries.summary ILIKE $7 OR (entries.entry_category = 'lab_result' AND entries.data->'ordered_definition'->>'code' ILIKE $7))
  AND (
    $8::uuid IS NULL
    OR entries.entry_category IN ('problem', 'allergy')
    OR entries.encounter_id = (SELECT id FROM selected_encounter)
    OR (entries.encounter_id IS NULL AND entries.visit_id = (SELECT visit_id FROM selected_encounter))
    OR (
      entries.encounter_id IS NULL AND entries.visit_id IS NULL
      AND entries.entry_category IN ('prescription', 'lab_result', 'ward_round')
      -- Only legacy events without explicit context use an encounter window.
      -- A later verification does not move the order into a subsequent visit.
      AND COALESCE((entries.data->>'ordered_at')::timestamptz, entries.occurred_at)
        >= (SELECT started_at FROM selected_encounter)
      AND COALESCE((entries.data->>'ordered_at')::timestamptz, entries.occurred_at)
        < COALESCE((SELECT ended_at FROM selected_encounter), 'infinity'::timestamptz)
    )
  )
ORDER BY entries.occurred_at DESC, entries.entry_id DESC
LIMIT $3
)
-- Resolve protected text only for the bounded page. Never send the complete
-- body, even for a short note. The protected detail read supplies the rest.
SELECT p.entry_id, p.entry_type, p.occurred_at, p.encounter_id, p.title, p.summary,
       p.data || CASE
         -- Only resolve the recorded membership of results on this cursor page.
         -- Never substitute the current catalogue or include unrelated tests.
         WHEN p.entry_type = 'lab_result' THEN jsonb_build_object('panels', coalesce((
           SELECT jsonb_agg(jsonb_build_object('id', panel->'id', 'name', panel->'name') ORDER BY panel->>'id')
           FROM lab_orders o
           CROSS JOIN LATERAL jsonb_array_elements_text(o.selected_panels->'test_ids') WITH ORDINALITY t(test, idx)
           CROSS JOIN LATERAL jsonb_array_elements(o.selected_panels->'panels') panel
           WHERE o.facility_id = $1 AND o.patient_id = $2 AND o.id = (p.data->>'order_id')::uuid
             AND t.test = p.data->>'test_id' AND substr(panel->>'member_bits', t.idx::int, 1) = '1'
         ), '[]'::jsonb))
         WHEN note.id IS NOT NULL THEN jsonb_build_object(
           'author_display_name', author.display_name,
           'preview', CASE WHEN length(excerpt.source) >= 6 THEN
             left(excerpt.source, least(180, length(excerpt.source) * 2 / 3)) || '…' END
         )
         WHEN amendment.id IS NOT NULL THEN jsonb_build_object(
           'author_display_name', author.display_name,
           'edit_reason', amendment.edit_reason,
           'previous_version_id', previous.id
         )
         ELSE '{}'::jsonb END AS data
FROM page p
LEFT JOIN clinical_notes note
  ON $9::boolean AND p.entry_type IN ('doctor_note','nursing_note','allied_health_note')
 AND note.facility_id = $1 AND note.patient_id = $2 AND note.id = p.entry_id
CROSS JOIN LATERAL (SELECT btrim(note.body, E' \t\n\r') AS source) excerpt
LEFT JOIN clinical_note_versions amendment
  ON $9::boolean AND p.entry_type = 'note_amendment'
 AND amendment.facility_id = $1 AND amendment.id = p.entry_id
 AND amendment.note_id = (p.data->>'note_id')::uuid
LEFT JOIN clinical_note_versions previous
  ON previous.facility_id = amendment.facility_id AND previous.note_id = amendment.note_id
 AND previous.version = amendment.version - 1
LEFT JOIN users author ON author.facility_id = $1
 AND author.id = COALESCE(note.created_by_user_id, amendment.created_by_user_id)
ORDER BY p.occurred_at DESC, p.entry_id DESC
"#,
    )
    .replace("@ward_round_timeline@", CHRONICLE_WARD_ROUND_TIMELINE)
});

fn decode_chronicle_section<T>(value: JsonValue, section: &'static str) -> anyhow::Result<Vec<T>>
where
    T: DeserializeOwned,
{
    serde_json::from_value(value)
        .with_context(|| format!("patient Chronicle section {section} could not be decoded"))
}

fn decode_optional_chronicle_value<T>(
    value: JsonValue,
    section: &'static str,
) -> anyhow::Result<Option<T>>
where
    T: DeserializeOwned,
{
    if value.is_null() {
        return Ok(None);
    }
    serde_json::from_value(value)
        .map(Some)
        .with_context(|| format!("patient Chronicle value {section} could not be decoded"))
}

fn patient_table_query(
    table: &'static str,
    fields: &'static str,
) -> QueryBuilder<'static, Postgres> {
    QueryBuilder::<Postgres>::new(format!(
        "SELECT id, patient_id, {fields} FROM {table} WHERE facility_id = "
    ))
}

fn apply_patient_cursor(
    query: &mut QueryBuilder<'static, Postgres>,
    facility_id: Uuid,
    patient_id: Uuid,
    time_column: &'static str,
    cursor: Option<ClinicalCursor>,
    limit: i64,
) {
    query.push_bind(facility_id);
    query.push(" AND patient_id = ");
    query.push_bind(patient_id);
    if let Some(cursor) = cursor {
        query.push(" AND (");
        query.push(time_column);
        query.push(", id) < (");
        query.push_bind(cursor.occurred_at);
        query.push(", ");
        query.push_bind(cursor.id);
        query.push(")");
    }
    query.push(" ORDER BY ");
    query.push(time_column);
    query.push(" DESC, id DESC LIMIT ");
    query.push_bind(limit);
}

async fn artifact_patient_id(
    pool: &PgPool,
    facility_id: Uuid,
    kind: ProblemArtifactKind,
    artifact_id: Uuid,
) -> anyhow::Result<Option<Uuid>> {
    let sql = match kind {
        ProblemArtifactKind::ClinicalNote => {
            "SELECT patient_id FROM clinical_notes WHERE facility_id = $1 AND id = $2"
        }
        ProblemArtifactKind::Prescription => {
            "SELECT patient_id FROM prescriptions WHERE facility_id = $1 AND id = $2"
        }
        ProblemArtifactKind::LabOrder => {
            "SELECT patient_id FROM lab_orders WHERE facility_id = $1 AND id = $2"
        }
        ProblemArtifactKind::Encounter => {
            "SELECT patient_id FROM encounters WHERE facility_id = $1 AND id = $2"
        }
    };

    Ok(sqlx::query_scalar::<_, Uuid>(sql)
        .bind(facility_id)
        .bind(artifact_id)
        .fetch_optional(pool)
        .await?)
}

async fn linked_problems_for_artifact(
    pool: &PgPool,
    facility_id: Uuid,
    artifact_kind: ProblemArtifactKind,
    artifact_id: Uuid,
) -> anyhow::Result<Vec<ProblemListItem>> {
    let rows = sqlx::query_as::<_, ProblemRow>(
        r#"
        SELECT patient_problems.id,
               patient_problems.patient_id,
               patient_problems.label,
               patient_problems.status,
               patient_problems.onset_date,
               patient_problems.created_at
        FROM problem_artifact_links
        JOIN patient_problems
          ON patient_problems.id = problem_artifact_links.problem_id
         AND patient_problems.facility_id = problem_artifact_links.facility_id
         AND patient_problems.patient_id = problem_artifact_links.patient_id
        WHERE problem_artifact_links.facility_id = $1
          AND problem_artifact_links.artifact_kind = $2
          AND problem_artifact_links.artifact_id = $3
        ORDER BY problem_artifact_links.created_at DESC, problem_artifact_links.id DESC
        LIMIT 100
        "#,
    )
    .bind(facility_id)
    .bind(codec::encode(artifact_kind)?)
    .bind(artifact_id)
    .fetch_all(pool)
    .await?;
    rows.into_iter().map(problem_from_row).collect()
}

fn template_from_row(row: TemplateRow) -> anyhow::Result<ClinicalNoteTemplate> {
    Ok(ClinicalNoteTemplate {
        id: row.id,
        title: row.title,
        note_type: codec::decode(&row.note_type)?,
        body_template: row.body_template,
        is_active: row.is_active,
    })
}

fn note_from_row(row: NoteRow) -> anyhow::Result<ClinicalNoteListItem> {
    Ok(ClinicalNoteListItem {
        id: row.id,
        patient_id: row.patient_id,
        encounter_id: row.encounter_id,
        note_type: codec::decode(&row.note_type)?,
        title: row.title,
        status: codec::decode(&row.status)?,
        version: row.version,
        updated_at: row.updated_at,
    })
}

fn note_detail_from_row(row: NoteDetailRow) -> anyhow::Result<ClinicalNoteDetail> {
    Ok(ClinicalNoteDetail {
        id: row.id,
        patient_id: row.patient_id,
        encounter_id: row.encounter_id,
        note_type: codec::decode(&row.note_type)?,
        title: row.title,
        body: row.body,
        status: codec::decode(&row.status)?,
        version: row.version,
        updated_at: row.updated_at,
    })
}

fn note_version_from_row(row: NoteVersionRow) -> anyhow::Result<ClinicalNoteVersion> {
    Ok(ClinicalNoteVersion {
        id: row.id,
        note_id: row.note_id,
        version: row.version,
        body: row.body,
        created_at: row.created_at,
    })
}

fn problem_from_row(row: ProblemRow) -> anyhow::Result<ProblemListItem> {
    Ok(ProblemListItem {
        id: row.id,
        patient_id: row.patient_id,
        label: row.label,
        status: codec::decode(&row.status)?,
        onset_date: row.onset_date,
        created_at: row.created_at,
    })
}

fn problem_artifact_link_from_row(
    row: ProblemArtifactLinkRow,
) -> anyhow::Result<ProblemArtifactLinkItem> {
    Ok(ProblemArtifactLinkItem {
        id: row.id,
        patient_id: row.patient_id,
        problem_id: row.problem_id,
        artifact_kind: codec::decode(&row.artifact_kind)?,
        artifact_id: row.artifact_id,
        created_at: row.created_at,
    })
}

fn allergy_from_row(row: AllergyRow) -> anyhow::Result<AllergyListItem> {
    Ok(AllergyListItem {
        id: row.id,
        patient_id: row.patient_id,
        substance: row.substance,
        reaction: row.reaction,
        severity: codec::decode(&row.severity)?,
        status: codec::decode(&row.status)?,
        created_at: row.created_at,
    })
}

fn prescription_from_row(row: PrescriptionRow) -> anyhow::Result<PrescriptionListItem> {
    Ok(PrescriptionListItem {
        prn_policy: row.prn_policy.map(|policy| policy.0),
        id: row.id,
        patient_id: row.patient_id,
        encounter_id: row.encounter_id,
        visit_id: row.visit_id,
        discharge_case_id: row.discharge_case_id,
        medication_name: row.medication_name,
        dose: row.dose,
        route: row.route,
        frequency: row.frequency,
        inventory_item_id: row.inventory_item_id,
        start_date: row.start_date,
        duration_days: row.duration_days,
        first_dose_at: row.first_dose_at,
        status: codec::decode(&row.status)?,
        prescribed_at: row.prescribed_at,
    })
}

fn chart_entry_from_row(row: ChartEntryRow) -> anyhow::Result<ChartEntryListItem> {
    Ok(ChartEntryListItem {
        id: row.id,
        observation_round_id: row.observation_round_id,
        patient_id: row.patient_id,
        encounter_id: row.encounter_id,
        visit_id: row.visit_id,
        entry_type: codec::decode(&row.entry_type)?,
        measured_at: row.measured_at,
        value: row.value,
        unit: row.unit,
    })
}
