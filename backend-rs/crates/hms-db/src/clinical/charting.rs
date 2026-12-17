//! Facility-scoped configurable chart workflow. Scalar chart entries keep their own store.
use chrono::{DateTime, Utc};
use hms_domain::charting::*;
use hms_domain::deployment::FeatureKey;
use serde_json::json;
use sqlx::{types::Json, FromRow, Postgres, QueryBuilder, Transaction};
use uuid::Uuid;

use super::{medication_access as access, ClinicalCursor};
use crate::{admin, codec, PgPool};

pub type ChartActor = access::MedicationActor;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChartError {
    Missing,
    Conflict,
    Invalid(&'static str),
}

impl std::fmt::Display for ChartError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Missing => f.write_str("Chart or care context was not found."),
            Self::Conflict => {
                f.write_str("Review the current chart and retry the unchanged command.")
            }
            Self::Invalid(message) => f.write_str(message),
        }
    }
}
impl std::error::Error for ChartError {}

#[derive(Clone, Copy)]
pub enum AssignmentScope {
    Patient,
    Encounter(Uuid),
    Admission(Uuid),
    All,
}

async fn begin<'a>(
    pool: &'a PgPool,
    actor: &mut ChartActor,
    patient: Option<Uuid>,
) -> anyhow::Result<Transaction<'a, Postgres>> {
    let mut tx = pool.begin().await?;
    let features: &[_] = if patient.is_some() {
        &[FeatureKey::Patients, FeatureKey::Encounters]
    } else {
        &[FeatureKey::Encounters]
    };
    access::verify(&mut tx, actor, features).await?;
    if let Some(patient) = patient {
        access::patient(&mut tx, actor, patient).await?;
    }
    Ok(tx)
}

#[derive(Clone, Copy)]
struct ChartCommandAuthority {
    all_wards_expires_at: Option<DateTime<Utc>>,
}

fn cap_deadline(actor: &mut ChartActor, expires_at: Option<DateTime<Utc>>) {
    if let (Some(proof), Some(expires_at)) = (actor.identity.authorization.as_mut(), expires_at) {
        proof.valid_until = proof.valid_until.min(expires_at);
    }
}

impl ChartCommandAuthority {
    fn retain_ward(self, actor: &mut ChartActor, admission: Option<Uuid>) {
        if admission.is_some() && actor.can_view_all_wards {
            cap_deadline(actor, self.all_wards_expires_at);
        }
    }
}

async fn begin_command<'a>(
    pool: &'a PgPool,
    actor: &mut ChartActor,
    patient: Uuid,
) -> anyhow::Result<(Transaction<'a, Postgres>, ChartCommandAuthority)> {
    let mut tx = pool.begin().await?;
    access::verify(
        &mut tx,
        actor,
        &[FeatureKey::Patients, FeatureKey::Encounters],
    )
    .await?;
    // The retained user lock serializes ordinary grant changes. Sample current
    // time under that lock so natural expiry cannot outlive privilege versions.
    // A durable grant or the longest active grant backs each permission.
    let (allowed, clinical_expiry, all_wards, all_wards_expires_at):
        (bool, Option<DateTime<Utc>>, bool, Option<DateTime<Utc>>) =
        hms_observability::observe_db_query(
            "clinical.charts.command_authority",
            sqlx::query_as(
                r#"
                WITH point AS MATERIALIZED (SELECT clock_timestamp() AS at),
                grants AS (
                    SELECT permission_code, NULL::timestamptz AS ends_at
                    FROM user_permissions WHERE user_id=$2
                    UNION ALL
                    SELECT p.permission_code, p.ends_at FROM permission_assignments p CROSS JOIN point
                    WHERE p.facility_id=$1 AND p.grantee_user_id=$2
                      AND p.scope_type='facility' AND p.scope_id IS NULL AND p.status='active'
                      AND p.starts_at<=point.at AND (p.ends_at IS NULL OR p.ends_at>point.at)
                    UNION ALL
                    SELECT d.permission_code, d.ends_at FROM delegations d CROSS JOIN point
                    WHERE d.facility_id=$1 AND d.delegate_user_id=$2 AND d.status='active'
                      AND d.starts_at<=point.at AND (d.ends_at IS NULL OR d.ends_at>point.at)
                ), effective AS (
                    SELECT permission_code,
                           CASE WHEN bool_or(ends_at IS NULL) THEN NULL ELSE max(ends_at) END AS expiry
                    FROM grants GROUP BY permission_code
                ), clinical AS (
                    SELECT expiry FROM effective WHERE permission_code IN
                        ('patient.demographics.view','clinical_documentation.view','clinical_documentation.manage')
                ), ward AS (
                    SELECT expiry FROM effective WHERE permission_code IN
                        ('ward_board.view_all','admin.staff.manage','admin.authority.manage')
                )
                SELECT
                    (SELECT count(*) FROM clinical)=3
                    AND (SELECT count(*) FROM effective_user_patient_visibility
                         WHERE user_id=$2 AND visibility IN ('demographics','full_clinical'))=2
                    AND (SELECT count(*) FROM effective_user_features
                         WHERE user_id=$2 AND feature_key IN ('patients','encounters'))=2,
                    (SELECT min(expiry) FROM clinical),
                    EXISTS (SELECT 1 FROM ward),
                    (SELECT CASE WHEN bool_or(expiry IS NULL) THEN NULL ELSE max(expiry) END FROM ward)
                "#,
            )
            .bind(actor.identity.facility_id)
            .bind(actor.identity.user_id)
            .fetch_one(&mut *tx),
        )
        .await?;
    if !allowed {
        return Err(access::MedicationAccessError::AuthorityExpired.into());
    }
    cap_deadline(actor, clinical_expiry);
    actor.can_view_all_wards &= all_wards;
    access::patient(&mut tx, actor, patient).await?;
    Ok((
        tx,
        ChartCommandAuthority {
            all_wards_expires_at,
        },
    ))
}

async fn finish(tx: Transaction<'_, Postgres>, actor: &ChartActor) -> anyhow::Result<()> {
    let mut tx = tx;
    access::deadline(&mut tx, actor).await?;
    tx.commit().await?;
    Ok(())
}

async fn audit(
    tx: &mut Transaction<'_, Postgres>,
    actor: &ChartActor,
    id: Uuid,
    resource: &str,
    event: &str,
) -> anyhow::Result<()> {
    admin::insert_audit_event_tx(
        tx,
        admin::NewAuditEvent {
            facility_id: actor.identity.facility_id,
            actor_user_id: Some(actor.identity.user_id),
            request_id: actor.identity.request_id.clone(),
            event_type: event.into(),
            resource_type: resource.into(),
            resource_id: Some(id),
            metadata: json!({}),
        },
    )
    .await
}

fn page<'a>(
    q: &mut QueryBuilder<'a, Postgres>,
    time: &str,
    id: &str,
    cursor: Option<ClinicalCursor>,
    limit: i64,
) {
    if let Some(cursor) = cursor {
        q.push(" AND (")
            .push(time)
            .push(",")
            .push(id)
            .push(") < (")
            .push_bind(cursor.occurred_at)
            .push(",")
            .push_bind(cursor.id)
            .push(")");
    }
    q.push(" ORDER BY ")
        .push(time)
        .push(" DESC,")
        .push(id)
        .push(" DESC LIMIT ")
        .push_bind(limit);
}

type TemplateRow = (Uuid, i32, bool, Json<ChartSchema>, DateTime<Utc>);

fn template((id, version, active, schema, published_at): TemplateRow) -> PublishedChartTemplate {
    PublishedChartTemplate {
        id,
        version,
        active,
        schema: schema.0,
        published_at,
    }
}

pub async fn list_templates(
    pool: &PgPool,
    mut actor: ChartActor,
    cursor: Option<ClinicalCursor>,
    limit: i64,
    active_only: bool,
) -> anyhow::Result<Vec<ChartTemplateChoice>> {
    let mut tx = begin(pool, &mut actor, None).await?;
    let mut q = QueryBuilder::new("SELECT t.id,v.version,v.active,v.schema->>'title',v.scope,v.published_at FROM configured_chart_templates t JOIN configured_chart_template_versions v ON (v.facility_id,v.template_id,v.version)=(t.facility_id,t.id,t.current_version) WHERE t.facility_id=");
    q.push_bind(actor.identity.facility_id);
    if active_only {
        q.push(" AND v.active");
    }
    page(&mut q, "t.published_at", "t.id", cursor, limit);
    let rows: Vec<(Uuid, i32, bool, String, String, DateTime<Utc>)> =
        q.build_query_as().fetch_all(&mut *tx).await?;
    let rows = rows
        .into_iter()
        .map(|(id, version, active, title, scope, published_at)| {
            Ok(ChartTemplateChoice {
                id,
                version,
                active,
                title,
                scope: codec::decode(&scope)?,
                published_at,
            })
        })
        .collect::<anyhow::Result<_>>()?;
    finish(tx, &actor).await?;
    Ok(rows)
}

pub async fn get_template(
    pool: &PgPool,
    mut actor: ChartActor,
    id: Uuid,
    version: Option<i32>,
) -> anyhow::Result<PublishedChartTemplate> {
    let mut tx = begin(pool, &mut actor, None).await?;
    let row: TemplateRow = sqlx::query_as("SELECT t.id,v.version,v.active,v.schema,v.published_at FROM configured_chart_templates t JOIN configured_chart_template_versions v ON (v.facility_id,v.template_id,v.version)=(t.facility_id,t.id,COALESCE($3,t.current_version)) WHERE t.facility_id=$1 AND t.id=$2")
        .bind(actor.identity.facility_id).bind(id).bind(version).fetch_optional(&mut *tx).await?
        .ok_or(ChartError::Missing)?;
    finish(tx, &actor).await?;
    Ok(template(row))
}

pub async fn publication_receipt(
    pool: &PgPool,
    mut actor: ChartActor,
    request: Uuid,
) -> anyhow::Result<ChartTemplatePublicationReceipt> {
    let mut tx = begin(pool, &mut actor, None).await?;
    let row: TemplateRow = sqlx::query_as(
        "SELECT template_id,version,active,schema,published_at
         FROM configured_chart_template_versions
         WHERE facility_id=$1 AND published_by=$2 AND client_request_id=$3",
    )
    .bind(actor.identity.facility_id)
    .bind(actor.identity.user_id)
    .bind(request)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ChartError::Missing)?;
    let receipt = ChartTemplatePublicationReceipt {
        client_request_id: request,
        published_by_user_id: actor.identity.user_id,
        template: template(row),
    };
    finish(tx, &actor).await?;
    Ok(receipt)
}

pub async fn publish(
    pool: &PgPool,
    mut actor: ChartActor,
    id: Uuid,
    input: PublishChartTemplate,
) -> anyhow::Result<PublishedChartTemplate> {
    validate_chart_schema(&input.schema).map_err(ChartError::Invalid)?;
    if id.is_nil()
        || input.client_request_id.is_nil()
        || input.expected_version < 0
        || serde_json::to_vec(&input.schema)?.len() > 48_000
    {
        return Err(
            ChartError::Invalid("The chart definition or request reference is invalid.").into(),
        );
    }
    let next = input
        .expected_version
        .checked_add(1)
        .ok_or(ChartError::Conflict)?;
    let mut tx = begin(pool, &mut actor, None).await?;
    let facility = actor.identity.facility_id;
    let user = actor.identity.user_id;
    let now: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *tx)
        .await?;
    let saved: Option<TemplateRow> = sqlx::query_as("SELECT template_id,version,active,schema,published_at FROM configured_chart_template_versions WHERE facility_id=$1 AND published_by=$2 AND client_request_id=$3")
        .bind(facility).bind(user).bind(input.client_request_id).fetch_optional(&mut *tx).await?;
    if let Some(saved) = saved {
        if saved.0 != id
            || saved.1 != next
            || saved.2 != input.active
            || serde_json::to_value(&saved.3 .0)? != serde_json::to_value(&input.schema)?
        {
            return Err(ChartError::Conflict.into());
        }
        finish(tx, &actor).await?;
        return Ok(template(saved));
    }
    let changed = if input.expected_version == 0 {
        sqlx::query("INSERT INTO configured_chart_templates(facility_id,id,current_version,published_at) VALUES($1,$2,1,$3) ON CONFLICT DO NOTHING")
            .bind(facility).bind(id).bind(now).execute(&mut *tx).await?
    } else {
        sqlx::query("UPDATE configured_chart_templates SET current_version=$3,published_at=$4 WHERE facility_id=$1 AND id=$2 AND current_version=$5")
            .bind(facility).bind(id).bind(next).bind(now).bind(input.expected_version).execute(&mut *tx).await?
    };
    if changed.rows_affected() != 1 {
        return Err(ChartError::Conflict.into());
    }
    sqlx::query("INSERT INTO configured_chart_template_versions(facility_id,template_id,version,scope,active,schema,published_at,published_by,client_request_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)")
        .bind(facility).bind(id).bind(next).bind(codec::encode(input.schema.scope)?).bind(input.active)
        .bind(Json(&input.schema)).bind(now).bind(user).bind(input.client_request_id).execute(&mut *tx).await?;
    audit(
        &mut tx,
        &actor,
        id,
        "configured_chart_template",
        "configured_chart.template.published",
    )
    .await?;
    finish(tx, &actor).await?;
    Ok(PublishedChartTemplate {
        id,
        version: next,
        active: input.active,
        schema: input.schema,
        published_at: now,
    })
}

const ASSIGNMENT_JOIN: &str = " FROM configured_chart_assignments a JOIN configured_chart_template_versions v ON (v.facility_id,v.template_id,v.version)=(a.facility_id,a.template_id,a.template_version) WHERE a.facility_id=";

#[derive(FromRow)]
struct AssignmentRow {
    id: Uuid,
    patient_id: Uuid,
    encounter_id: Option<Uuid>,
    admission_id: Option<Uuid>,
    template_id: Uuid,
    template_version: i32,
    schema: Json<ChartSchema>,
    active: bool,
    published_at: DateTime<Utc>,
    status: String,
    version: i32,
    created_at: DateTime<Utc>,
    created_by: Uuid,
}

impl AssignmentRow {
    fn original_result(
        mut self,
        version: i32,
        status: ChartAssignmentStatus,
    ) -> anyhow::Result<ChartAssignment> {
        self.version = version;
        self.status = status.as_str().into();
        self.dto()
    }

    fn original_assignment_input(&self) -> AssignChart {
        AssignChart {
            id: self.id,
            template_id: self.template_id,
            template_version: self.template_version,
            encounter_id: self.encounter_id,
            admission_id: self.admission_id,
        }
    }

    fn dto(self) -> anyhow::Result<ChartAssignment> {
        Ok(ChartAssignment {
            id: self.id,
            patient_id: self.patient_id,
            encounter_id: self.encounter_id,
            admission_id: self.admission_id,
            template: template((
                self.template_id,
                self.template_version,
                self.active,
                self.schema,
                self.published_at,
            )),
            status: codec::decode(&self.status)?,
            version: self.version,
            created_at: self.created_at,
            discontinuation: None,
        })
    }
}

async fn find_assignment(
    tx: &mut Transaction<'_, Postgres>,
    facility: Uuid,
    patient: Uuid,
    id: Uuid,
    for_update: bool,
) -> anyhow::Result<Option<AssignmentRow>> {
    let mut q = QueryBuilder::new("SELECT a.id,a.patient_id,a.encounter_id,a.admission_id,a.template_id,a.template_version,v.schema,v.active,v.published_at,a.status,a.version,a.created_at,a.created_by");
    q.push(ASSIGNMENT_JOIN)
        .push_bind(facility)
        .push(" AND a.patient_id=")
        .push_bind(patient)
        .push(" AND a.id=")
        .push_bind(id);
    if for_update {
        q.push(" FOR UPDATE OF a");
    }
    Ok(q.build_query_as().fetch_optional(&mut **tx).await?)
}

pub async fn list_assignments(
    pool: &PgPool,
    mut actor: ChartActor,
    patient: Uuid,
    scope: AssignmentScope,
    cursor: Option<ClinicalCursor>,
    limit: i64,
) -> anyhow::Result<Vec<ChartAssignmentChoice>> {
    let mut tx = begin(pool, &mut actor, Some(patient)).await?;
    let mut q = QueryBuilder::new("SELECT a.id,a.template_id,a.template_version,v.schema->>'title',a.status,a.version,a.created_at");
    q.push(ASSIGNMENT_JOIN)
        .push_bind(actor.identity.facility_id)
        .push(" AND a.patient_id=")
        .push_bind(patient);
    match scope {
        AssignmentScope::Patient => {
            q.push(" AND a.scope='patient'");
        }
        AssignmentScope::Encounter(id) => {
            q.push(" AND a.encounter_id=").push_bind(id);
        }
        AssignmentScope::Admission(id) => {
            q.push(" AND a.admission_id=").push_bind(id);
        }
        AssignmentScope::All => {}
    }
    page(&mut q, "a.created_at", "a.id", cursor, limit);
    let rows: Vec<(Uuid, Uuid, i32, String, String, i32, DateTime<Utc>)> =
        q.build_query_as().fetch_all(&mut *tx).await?;
    let rows = rows
        .into_iter()
        .map(
            |(id, template_id, template_version, title, status, version, created_at)| {
                Ok(ChartAssignmentChoice {
                    id,
                    template_id,
                    template_version,
                    title,
                    status: codec::decode(&status)?,
                    version,
                    created_at,
                })
            },
        )
        .collect::<anyhow::Result<_>>()?;
    finish(tx, &actor).await?;
    Ok(rows)
}

pub async fn get_assignment(
    pool: &PgPool,
    mut actor: ChartActor,
    patient: Uuid,
    id: Uuid,
) -> anyhow::Result<ChartAssignment> {
    let mut tx = begin(pool, &mut actor, Some(patient)).await?;
    let facility = actor.identity.facility_id;
    let mut item = find_assignment(&mut tx, facility, patient, id, false)
        .await?
        .ok_or(ChartError::Missing)?
        .dto()?;
    if item.status == ChartAssignmentStatus::Discontinued {
        let evidence = sqlx::query_as::<_, (Option<String>, Uuid, DateTime<Utc>)>(
            "SELECT discontinuation_reason,changed_by,changed_at
             FROM configured_chart_assignment_changes
             WHERE facility_id=$1 AND patient_id=$2 AND assignment_id=$3 AND expected_version=$4
               AND status='discontinued'",
        )
        .bind(facility)
        .bind(patient)
        .bind(id)
        .bind(item.version - 1)
        .fetch_optional(&mut *tx)
        .await?;
        item.discontinuation =
            evidence.map(|(reason, changed_by, changed_at)| ChartDiscontinuation {
                reason,
                changed_by,
                changed_at,
            });
    }
    finish(tx, &actor).await?;
    Ok(item)
}

async fn require_current_context(
    tx: &mut Transaction<'_, Postgres>,
    actor: &ChartActor,
    patient: Uuid,
    encounter: Option<Uuid>,
    admission: Option<Uuid>,
    measured_at: Option<DateTime<Utc>>,
) -> anyhow::Result<()> {
    let facility = actor.identity.facility_id;
    let context: Option<(String, DateTime<Utc>, Option<DateTime<Utc>>)> = if let Some(id) =
        encounter
    {
        sqlx::query_as("SELECT status,started_at,ended_at FROM encounters WHERE facility_id=$1 AND patient_id=$2 AND id=$3 FOR SHARE")
            .bind(facility).bind(patient).bind(id).fetch_optional(&mut **tx).await?
    } else if let Some(id) = admission {
        let wards = access::wards(tx, actor).await?;
        access::admission(tx, actor, &wards, id, patient, true).await?;
        sqlx::query_as("SELECT status,admitted_at,discharged_at FROM admission_cases WHERE facility_id=$1 AND patient_id=$2 AND id=$3 AND status IN ('admitted','discharge_pending') FOR SHARE")
            .bind(facility).bind(patient).bind(id).fetch_optional(&mut **tx).await?
    } else {
        return Ok(());
    };
    let (status, started, ended) = context.ok_or(ChartError::Missing)?;
    if ended.is_some()
        || matches!(
            status.as_str(),
            "cancelled" | "completed" | "finished" | "closed"
        )
        || measured_at.is_some_and(|time| time < started)
    {
        return Err(ChartError::Conflict.into());
    }
    Ok(())
}

pub async fn assign(
    pool: &PgPool,
    mut actor: ChartActor,
    patient: Uuid,
    input: AssignChart,
) -> anyhow::Result<ChartAssignment> {
    if input.id.is_nil() {
        return Err(ChartError::Invalid("An assignment request reference is required.").into());
    }
    let (mut tx, authority) = begin_command(pool, &mut actor, patient).await?;
    let facility = actor.identity.facility_id;
    if let Some(saved) = find_assignment(&mut tx, facility, patient, input.id, true).await? {
        if saved.created_by != actor.identity.user_id
            || (
                saved.template_id,
                saved.template_version,
                saved.encounter_id,
                saved.admission_id,
            ) != (
                input.template_id,
                input.template_version,
                input.encounter_id,
                input.admission_id,
            )
        {
            return Err(ChartError::Conflict.into());
        }
        require_receipt_ward(&mut tx, &mut actor, authority, &saved).await?;
        let result = saved.original_result(1, ChartAssignmentStatus::Active)?;
        finish(tx, &actor).await?;
        return Ok(result);
    }
    let scope: String = sqlx::query_scalar("SELECT v.scope FROM configured_chart_templates t JOIN configured_chart_template_versions v ON (v.facility_id,v.template_id,v.version)=(t.facility_id,t.id,t.current_version) WHERE t.facility_id=$1 AND t.id=$2 AND t.current_version=$3 AND v.active FOR SHARE OF t")
        .bind(facility).bind(input.template_id).bind(input.template_version).fetch_optional(&mut *tx).await?.ok_or(ChartError::Missing)?;
    if !matches!(
        (scope.as_str(), input.encounter_id, input.admission_id),
        ("patient", None, None) | ("encounter", Some(_), None) | ("admission", None, Some(_))
    ) {
        return Err(ChartError::Invalid(
            "The selected care context does not match the chart template.",
        )
        .into());
    }
    authority.retain_ward(&mut actor, input.admission_id);
    require_current_context(
        &mut tx,
        &actor,
        patient,
        input.encounter_id,
        input.admission_id,
        None,
    )
    .await?;
    sqlx::query("INSERT INTO configured_chart_assignments(facility_id,id,patient_id,template_id,template_version,scope,encounter_id,admission_id,status,version,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'active',1,$9)")
        .bind(facility).bind(input.id).bind(patient).bind(input.template_id).bind(input.template_version).bind(scope).bind(input.encounter_id).bind(input.admission_id).bind(actor.identity.user_id)
        .execute(&mut *tx).await?;
    audit(
        &mut tx,
        &actor,
        input.id,
        "configured_chart_assignment",
        "configured_chart.assigned",
    )
    .await?;
    let result = find_assignment(&mut tx, facility, patient, input.id, false)
        .await?
        .ok_or(ChartError::Missing)?
        .dto()?;
    finish(tx, &actor).await?;
    Ok(result)
}

pub async fn change_assignment(
    pool: &PgPool,
    mut actor: ChartActor,
    patient: Uuid,
    id: Uuid,
    input: ChangeChartAssignment,
) -> anyhow::Result<ChartAssignment> {
    if input.client_request_id.is_nil() || input.expected_version < 1 {
        return Err(ChartError::Invalid(
            "An assignment request and its current version are required.",
        )
        .into());
    }
    if let Some(reason) = input.discontinuation_reason.as_deref() {
        if input.status != ChartAssignmentStatus::Discontinued {
            return Err(ChartError::Invalid("A reason applies only to discontinuation.").into());
        }
        if reason.trim().is_empty() || reason.chars().count() > 1000 || reason.contains('\0') {
            return Err(ChartError::Invalid(
                "Enter a discontinuation reason of up to 1,000 characters.",
            )
            .into());
        }
    }
    let (mut tx, authority) = begin_command(pool, &mut actor, patient).await?;
    let facility = actor.identity.facility_id;
    let source = find_assignment(&mut tx, facility, patient, id, true)
        .await?
        .ok_or(ChartError::Missing)?;
    if let Some(saved) =
        read_assignment_change(&mut tx, facility, patient, input.client_request_id).await?
    {
        let reviewed = saved.original_input(input.client_request_id)?;
        if saved.assignment_id != id
            || saved.changed_by != actor.identity.user_id
            || reviewed != input
        {
            return Err(ChartError::Conflict.into());
        }
        require_receipt_ward(&mut tx, &mut actor, authority, &source).await?;
        let result = saved.result(source)?;
        finish(tx, &actor).await?;
        return Ok(result);
    }
    let status: ChartAssignmentStatus = codec::decode(&source.status)?;
    if source.version != input.expected_version || !status.allows(input.status) {
        return Err(ChartError::Conflict.into());
    }
    authority.retain_ward(&mut actor, source.admission_id);
    if input.status == ChartAssignmentStatus::Active {
        require_current_context(
            &mut tx,
            &actor,
            patient,
            source.encounter_id,
            source.admission_id,
            None,
        )
        .await?;
    } else if let Some(admission) = source.admission_id {
        let wards = access::wards(&mut tx, &actor).await?;
        access::admission(&mut tx, &actor, &wards, admission, patient, false).await?;
    }
    let encoded = input.status.as_str();
    sqlx::query(
        "UPDATE configured_chart_assignments SET status=$4,version=version+1
         WHERE facility_id=$1 AND patient_id=$2 AND id=$3",
    )
    .bind(facility)
    .bind(patient)
    .bind(id)
    .bind(encoded)
    .execute(&mut *tx)
    .await?;
    let saved: AssignmentChangeRow = sqlx::query_as(
        "INSERT INTO configured_chart_assignment_changes(facility_id,client_request_id,patient_id,assignment_id,
            expected_version,status,changed_by,discontinuation_reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING assignment_id,expected_version,status,changed_by,changed_at,discontinuation_reason",
    )
    .bind(facility)
    .bind(input.client_request_id)
    .bind(patient)
    .bind(id)
    .bind(input.expected_version)
    .bind(encoded)
    .bind(actor.identity.user_id)
    .bind(input.discontinuation_reason)
    .fetch_one(&mut *tx)
    .await?;
    audit(
        &mut tx,
        &actor,
        id,
        "configured_chart_assignment",
        "configured_chart.assignment.changed",
    )
    .await?;
    let result = saved.result(source)?;
    finish(tx, &actor).await?;
    Ok(result)
}

#[derive(FromRow)]
struct AssignmentChangeRow {
    assignment_id: Uuid,
    expected_version: i32,
    status: String,
    changed_by: Uuid,
    changed_at: DateTime<Utc>,
    discontinuation_reason: Option<String>,
}

impl AssignmentChangeRow {
    fn original_input(&self, client_request_id: Uuid) -> anyhow::Result<ChangeChartAssignment> {
        Ok(ChangeChartAssignment {
            client_request_id,
            expected_version: self.expected_version,
            status: codec::decode(&self.status)?,
            discontinuation_reason: self.discontinuation_reason.clone(),
        })
    }

    fn result(self, assignment: AssignmentRow) -> anyhow::Result<ChartAssignment> {
        let status = codec::decode(&self.status)?;
        let version = self
            .expected_version
            .checked_add(1)
            .ok_or(ChartError::Conflict)?;
        let mut result = assignment.original_result(version, status)?;
        result.discontinuation =
            (status == ChartAssignmentStatus::Discontinued).then(|| ChartDiscontinuation {
                reason: self.discontinuation_reason,
                changed_by: self.changed_by,
                changed_at: self.changed_at,
            });
        Ok(result)
    }
}

async fn read_assignment_change(
    tx: &mut Transaction<'_, Postgres>,
    facility: Uuid,
    patient: Uuid,
    request: Uuid,
) -> anyhow::Result<Option<AssignmentChangeRow>> {
    Ok(sqlx::query_as(
        "SELECT assignment_id,expected_version,status,changed_by,changed_at,discontinuation_reason
         FROM configured_chart_assignment_changes
         WHERE facility_id=$1 AND patient_id=$2 AND client_request_id=$3",
    )
    .bind(facility)
    .bind(patient)
    .bind(request)
    .fetch_optional(&mut **tx)
    .await?)
}

#[derive(FromRow)]
struct ObservationRow {
    id: Uuid,
    assignment_id: Uuid,
    assignment_version: i32,
    measured_at: DateTime<Utc>,
    observation_values: Json<observation_wire::ExactObservationValues>,
    critical_fields: Vec<String>,
    recorded_by: Uuid,
    recorded_at: DateTime<Utc>,
}

impl ObservationRow {
    fn dto(self) -> ChartObservation {
        ChartObservation {
            id: self.id,
            assignment_id: self.assignment_id,
            measured_at: self.measured_at,
            values: self.observation_values.0.into_values(),
            critical_fields: self.critical_fields,
        }
    }
}

pub async fn record_observation(
    pool: &PgPool,
    mut actor: ChartActor,
    patient: Uuid,
    assignment: Uuid,
    input: RecordChartObservation,
) -> anyhow::Result<ChartObservation> {
    if input.id.is_nil() || serde_json::to_vec(&input.values)?.len() > 24_000 {
        return Err(ChartError::Invalid("The observation or request reference is invalid.").into());
    }
    let measured_at = DateTime::from_timestamp_micros(input.measured_at.timestamp_micros())
        .ok_or(ChartError::Invalid("The observation time is invalid."))?;
    let (mut tx, authority) = begin_command(pool, &mut actor, patient).await?;
    let facility = actor.identity.facility_id;
    let source = find_assignment(&mut tx, facility, patient, assignment, true)
        .await?
        .ok_or(ChartError::Missing)?;
    let evaluated =
        evaluate_chart_values(&source.schema.0, input.values).map_err(ChartError::Invalid)?;
    let existing: Option<ObservationRow> = sqlx::query_as("SELECT id,assignment_id,assignment_version,measured_at,observation_values,critical_fields,recorded_by,recorded_at FROM configured_chart_observations WHERE facility_id=$1 AND patient_id=$2 AND assignment_id=$3 AND id=$4")
        .bind(facility).bind(patient).bind(assignment).bind(input.id).fetch_optional(&mut *tx).await?;
    if let Some(existing) = existing {
        if existing.recorded_by != actor.identity.user_id
            || existing.measured_at != measured_at
            || existing.assignment_version != input.assignment_version
            || existing.observation_values.0.values() != &evaluated.values
        {
            return Err(ChartError::Conflict.into());
        }
        require_receipt_ward(&mut tx, &mut actor, authority, &source).await?;
        finish(tx, &actor).await?;
        return Ok(existing.dto());
    }
    let not_future: bool = sqlx::query_scalar("SELECT $1::timestamptz<=clock_timestamp()")
        .bind(measured_at)
        .fetch_one(&mut *tx)
        .await?;
    if !not_future {
        return Err(ChartError::Invalid("The observation time cannot be in the future.").into());
    }
    if source.version != input.assignment_version || source.status != "active" {
        return Err(ChartError::Conflict.into());
    }
    authority.retain_ward(&mut actor, source.admission_id);
    require_current_context(
        &mut tx,
        &actor,
        patient,
        source.encounter_id,
        source.admission_id,
        Some(measured_at),
    )
    .await?;
    sqlx::query("INSERT INTO configured_chart_observations(facility_id,id,patient_id,assignment_id,assignment_version,measured_at,observation_values,critical_fields,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)")
        .bind(facility).bind(input.id).bind(patient).bind(assignment).bind(input.assignment_version).bind(measured_at)
        .bind(Json(&evaluated.values)).bind(&evaluated.critical_fields).bind(actor.identity.user_id).execute(&mut *tx).await?;
    if let Some(admission) = source
        .admission_id
        .filter(|_| !evaluated.critical_fields.is_empty())
    {
        sqlx::query("INSERT INTO nursing_alerts(id,facility_id,admission_case_id,patient_id,severity,title,status,created_by_user_id) VALUES($1,$2,$3,$4,'critical','Critical chart observation','open',$5)")
            .bind(Uuid::new_v4()).bind(facility).bind(admission).bind(patient).bind(actor.identity.user_id).execute(&mut *tx).await?;
    }
    audit(
        &mut tx,
        &actor,
        input.id,
        "configured_chart_observation",
        "configured_chart.observation.recorded",
    )
    .await?;
    finish(tx, &actor).await?;
    Ok(ChartObservation {
        id: input.id,
        assignment_id: assignment,
        measured_at,
        values: evaluated.values,
        critical_fields: evaluated.critical_fields,
    })
}

async fn require_receipt_ward(
    tx: &mut Transaction<'_, Postgres>,
    actor: &mut ChartActor,
    authority: ChartCommandAuthority,
    source: &AssignmentRow,
) -> anyhow::Result<()> {
    if let Some(admission) = source.admission_id {
        authority.retain_ward(actor, Some(admission));
        let wards = access::wards(tx, actor).await?;
        access::admission(tx, actor, &wards, admission, source.patient_id, false).await?;
    }
    Ok(())
}

fn original_observation_input(
    saved: &ObservationRow,
    schema: &ChartSchema,
) -> anyhow::Result<RecordChartObservation> {
    let mut values = saved.observation_values.0.values().clone();
    for field in &schema.fields {
        if matches!(&field.rule, ChartFieldRule::Calculated { .. }) {
            values.remove(&field.key);
        }
    }
    // Validate the retained evidence against the pinned schema. Calculated
    // data is displayed from the observation, never used as submitted input.
    let evaluated = evaluate_chart_values(schema, values.clone()).map_err(ChartError::Invalid)?;
    if &evaluated.values != saved.observation_values.0.values()
        || evaluated.critical_fields != saved.critical_fields
    {
        return Err(ChartError::Conflict.into());
    }
    Ok(RecordChartObservation {
        id: saved.id,
        assignment_version: saved.assignment_version,
        measured_at: saved.measured_at,
        values,
    })
}

pub async fn command_receipt(
    pool: &PgPool,
    mut actor: ChartActor,
    patient: Uuid,
    kind: ChartCommandKind,
    request: Uuid,
) -> anyhow::Result<ChartCommandReceipt> {
    if request.is_nil() {
        return Err(ChartError::Invalid("A chart request reference is required.").into());
    }
    let (mut tx, authority) = begin_command(pool, &mut actor, patient).await?;
    let facility = actor.identity.facility_id;
    let user = actor.identity.user_id;
    let (assignment_id, recorded_at, command) = match kind {
        ChartCommandKind::Assignment => {
            let source = find_assignment(&mut tx, facility, patient, request, false)
                .await?
                .filter(|source| source.created_by == user)
                .ok_or(ChartError::Missing)?;
            require_receipt_ward(&mut tx, &mut actor, authority, &source).await?;
            let recorded_at = source.created_at;
            let reviewed_input = source.original_assignment_input();
            let result = source.original_result(1, ChartAssignmentStatus::Active)?;
            (
                request,
                recorded_at,
                ChartCommandEvidence::Assignment {
                    reviewed_input,
                    result,
                },
            )
        }
        ChartCommandKind::Transition => {
            let saved: AssignmentChangeRow = sqlx::query_as(
                "SELECT assignment_id,expected_version,status,changed_by,changed_at,discontinuation_reason
                 FROM configured_chart_assignment_changes
                 WHERE facility_id=$1 AND patient_id=$2 AND client_request_id=$3 AND changed_by=$4",
            )
            .bind(facility)
            .bind(patient)
            .bind(request)
            .bind(user)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(ChartError::Missing)?;
            let source = find_assignment(&mut tx, facility, patient, saved.assignment_id, false)
                .await?
                .ok_or(ChartError::Missing)?;
            require_receipt_ward(&mut tx, &mut actor, authority, &source).await?;
            let reviewed_input = saved.original_input(request)?;
            let recorded_at = saved.changed_at;
            let assignment_id = saved.assignment_id;
            let result = saved.result(source)?;
            (
                assignment_id,
                recorded_at,
                ChartCommandEvidence::Transition {
                    reviewed_input,
                    result,
                },
            )
        }
        ChartCommandKind::Observation => {
            let saved: ObservationRow = sqlx::query_as(
                "SELECT id,assignment_id,assignment_version,measured_at,observation_values,
                        critical_fields,recorded_by,recorded_at
                 FROM configured_chart_observations
                 WHERE facility_id=$1 AND patient_id=$2 AND id=$3 AND recorded_by=$4",
            )
            .bind(facility)
            .bind(patient)
            .bind(request)
            .bind(user)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(ChartError::Missing)?;
            let source = find_assignment(&mut tx, facility, patient, saved.assignment_id, false)
                .await?
                .ok_or(ChartError::Missing)?;
            require_receipt_ward(&mut tx, &mut actor, authority, &source).await?;
            let reviewed_input = original_observation_input(&saved, &source.schema.0)?;
            let recorded_at = saved.recorded_at;
            let assignment_id = saved.assignment_id;
            let result = saved.dto();
            let template = source.dto()?.template;
            (
                assignment_id,
                recorded_at,
                ChartCommandEvidence::Observation {
                    reviewed_input,
                    result,
                    template,
                },
            )
        }
    };
    finish(tx, &actor).await?;
    Ok(ChartCommandReceipt {
        client_request_id: request,
        patient_id: patient,
        assignment_id,
        actor_user_id: user,
        recorded_at,
        command,
    })
}

pub async fn list_observations(
    pool: &PgPool,
    mut actor: ChartActor,
    patient: Uuid,
    assignment: Uuid,
    cursor: Option<ClinicalCursor>,
    limit: i64,
) -> anyhow::Result<Vec<ChartObservation>> {
    let mut tx = begin(pool, &mut actor, Some(patient)).await?;
    let facility = actor.identity.facility_id;
    find_assignment(&mut tx, facility, patient, assignment, false)
        .await?
        .ok_or(ChartError::Missing)?;
    let mut q = QueryBuilder::new("SELECT id,assignment_id,assignment_version,measured_at,observation_values,critical_fields,recorded_by,recorded_at FROM configured_chart_observations WHERE facility_id=");
    q.push_bind(facility)
        .push(" AND patient_id=")
        .push_bind(patient)
        .push(" AND assignment_id=")
        .push_bind(assignment);
    page(&mut q, "measured_at", "id", cursor, limit);
    let rows: Vec<ObservationRow> = q.build_query_as().fetch_all(&mut *tx).await?;
    finish(tx, &actor).await?;
    Ok(rows.into_iter().map(ObservationRow::dto).collect())
}

pub async fn trend(
    pool: &PgPool,
    mut actor: ChartActor,
    patient: Uuid,
    assignment: Uuid,
    input: ChartTrendQuery,
    cursor: Option<ClinicalCursor>,
    limit: i64,
) -> anyhow::Result<Vec<ChartTrendPoint>> {
    if input.before <= input.start || input.before - input.start > chrono::Duration::days(31) {
        return Err(ChartError::Invalid("Choose a trend range of at most 31 days.").into());
    }
    let mut tx = begin(pool, &mut actor, Some(patient)).await?;
    let facility = actor.identity.facility_id;
    let source = find_assignment(&mut tx, facility, patient, assignment, false)
        .await?
        .ok_or(ChartError::Missing)?;
    let bounds = trend_source(&source.schema.0, &input.field, input.component.as_deref()).ok_or(
        ChartError::Invalid("Choose a numeric field or a numeric paired component."),
    )?;
    let mut path = vec![input.field, "value".into()];
    path.extend(input.component);
    let mut q = QueryBuilder::new("SELECT id,measured_at,(observation_values #>> ");
    q.push_bind(path.clone())
        .push("::text[])::float8 FROM configured_chart_observations WHERE facility_id=")
        .push_bind(facility)
        .push(" AND patient_id=")
        .push_bind(patient)
        .push(" AND assignment_id=")
        .push_bind(assignment)
        .push(" AND measured_at>=")
        .push_bind(input.start)
        .push(" AND measured_at<")
        .push_bind(input.before)
        .push(" AND jsonb_typeof(observation_values #> ")
        .push_bind(path)
        .push("::text[])='number'");
    page(&mut q, "measured_at", "id", cursor, limit);
    let rows: Vec<(Uuid, DateTime<Utc>, f64)> = q.build_query_as().fetch_all(&mut *tx).await?;
    let result = rows
        .into_iter()
        .map(|(id, measured_at, value)| ChartTrendPoint {
            id,
            measured_at,
            value,
            unit: bounds.unit.clone(),
        })
        .collect();
    finish(tx, &actor).await?;
    Ok(result)
}
