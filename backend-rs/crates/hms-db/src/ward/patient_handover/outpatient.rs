//! Outpatient encounter authorization and handover evidence.
use super::*;
use crate::clinical::medication_access::require_current_features_tx;
use hms_domain::{
    deployment::{FeatureKey, PermissionCode},
    outpatient_handover::{
        OutpatientHandoverDetail, OutpatientHandoverListItem, OutpatientHandoverReceipt,
        OutpatientHandoverScope, RecordOutpatientHandoverRequest,
    },
};

type Tx<'a> = Transaction<'a, Postgres>;

#[derive(Debug, PartialEq, Eq)]
pub enum OutpatientError {
    AssignmentRequired,
    ClinicalAccessRequired,
    VisitClosed,
}

impl std::fmt::Display for OutpatientError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::AssignmentRequired => {
                f.write_str("Current encounter nursing assignment is required.")
            }
            Self::ClinicalAccessRequired => {
                f.write_str("Current ordinary clinical authority is required.")
            }
            Self::VisitClosed => f.write_str("An active outpatient consultation is required."),
        }
    }
}

impl std::error::Error for OutpatientError {}

#[derive(FromRow)]
struct Header {
    id: Uuid,
    author_user_id: Uuid,
    author_display_name: String,
    shift_date: NaiveDate,
    shift_type: String,
    intended_recipient_user_id: Option<Uuid>,
    intended_recipient_display_name: Option<String>,
    status: String,
    revision: i64,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl Header {
    fn scoped(self, scope: OutpatientHandoverScope) -> anyhow::Result<OutpatientHandoverListItem> {
        Ok(OutpatientHandoverListItem {
            id: self.id,
            patient_id: scope.patient_id,
            visit_id: scope.visit_id,
            encounter_id: scope.encounter_id,
            author_user_id: self.author_user_id,
            author_display_name: self.author_display_name,
            shift_date: self.shift_date,
            shift_type: codec::decode(&self.shift_type)?,
            intended_recipient_user_id: self.intended_recipient_user_id,
            intended_recipient_display_name: self.intended_recipient_display_name,
            status: codec::decode(&self.status)?,
            revision: self.revision,
            created_at: self.created_at,
            updated_at: self.updated_at,
        })
    }
}

const OUTPATIENT_HEADER: &str = "SELECT h.id,h.author_user_id,author.display_name AS author_display_name,
       r.shift_date,r.shift_type,r.intended_recipient_user_id,recipient.display_name AS intended_recipient_display_name,
       h.status,h.current_revision AS revision,h.created_at,h.updated_at
       FROM patient_handovers h
       JOIN users author ON author.id=h.author_user_id AND author.facility_id=h.facility_id
       JOIN patient_handover_revisions r ON r.handover_id=h.id AND r.facility_id=h.facility_id AND r.revision=h.current_revision
       LEFT JOIN users recipient ON recipient.id=r.intended_recipient_user_id AND recipient.facility_id=h.facility_id";

async fn verify_clinical(tx: &mut Tx<'_>, actor: &mut HandoverActor) -> anyhow::Result<()> {
    verify_actor(tx, actor).await?;
    require_current_features_tx(
        tx,
        actor.facility_id,
        actor.active_profile,
        &[
            FeatureKey::Nursing,
            FeatureKey::Patients,
            FeatureKey::Encounters,
        ],
    )
    .await
    .map_err(|error| {
        if error.is::<crate::clinical::medication_access::MedicationAccessError>() {
            OutpatientError::ClinicalAccessRequired.into()
        } else {
            error
        }
    })?;
    let permissions = [
        PermissionCode::NursingTaskManage,
        PermissionCode::PatientDemographicsView,
        PermissionCode::ClinicalDocumentationView,
    ]
    .into_iter()
    .map(codec::encode)
    .collect::<anyhow::Result<Vec<_>>>()?;
    let (allowed, deadline): (bool, Option<DateTime<Utc>>) = sqlx::query_as(
        "WITH point AS MATERIALIZED (SELECT clock_timestamp() AS at), effective AS (
            SELECT permission_code FROM user_permissions WHERE user_id=$2
            UNION SELECT p.permission_code FROM permission_assignments p CROSS JOIN point n
                WHERE p.facility_id=$1 AND p.grantee_user_id=$2 AND p.scope_type='facility'
                  AND p.scope_id IS NULL AND p.status='active' AND p.starts_at<=n.at
                  AND (p.ends_at IS NULL OR p.ends_at>n.at)
            UNION SELECT d.permission_code FROM delegations d CROSS JOIN point n
                WHERE d.facility_id=$1 AND d.delegate_user_id=$2 AND d.status='active'
                  AND d.starts_at<=n.at AND (d.ends_at IS NULL OR d.ends_at>n.at)
         ) SELECT NOT EXISTS (SELECT 1 FROM unnest($3::text[]) required(code)
             WHERE NOT EXISTS (SELECT 1 FROM effective e WHERE e.permission_code=required.code))
             AND (SELECT count(*) FROM effective_user_patient_visibility WHERE user_id=$2
                    AND visibility IN ('demographics','full_clinical'))=2
             AND (SELECT count(*) FROM effective_user_features WHERE user_id=$2
                    AND feature_key IN ('patients','encounters','nursing'))=3,
             (SELECT min(boundary) FROM user_authority_boundaries b
                CROSS JOIN LATERAL (VALUES(b.starts_at),(b.ends_at)) boundaries(boundary)
                CROSS JOIN point n WHERE b.facility_id=$1 AND b.user_id=$2 AND boundary>n.at)",
    )
    .bind(actor.facility_id)
    .bind(actor.user_id)
    .bind(permissions)
    .fetch_one(&mut **tx)
    .await?;
    if !allowed {
        return Err(OutpatientError::ClinicalAccessRequired.into());
    }
    if let Some(deadline) = deadline {
        actor.valid_until = actor.valid_until.min(deadline);
    }
    Ok(())
}

async fn eligible_nurse(
    tx: &mut Tx<'_>,
    facility: Uuid,
    encounter: Uuid,
    user: Uuid,
) -> anyhow::Result<bool> {
    let assignment: Option<Uuid> = sqlx::query_scalar(
        "SELECT a.id FROM encounter_care_team_assignments a
         JOIN users u ON u.id=a.user_id AND u.facility_id=$1 AND u.is_active
         WHERE a.encounter_id=$2 AND a.user_id=$3 AND a.role='nurse' AND a.is_active
         FOR SHARE OF a,u",
    )
    .bind(facility)
    .bind(encounter)
    .bind(user)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(assignment.is_some())
}

async fn start<'a>(
    pool: &'a PgPool,
    actor: &mut HandoverActor,
    scope: OutpatientHandoverScope,
    recipient: Option<Uuid>,
) -> anyhow::Result<(Tx<'a>, bool)> {
    let mut tx = pool.begin().await?;
    if let Some(user) = recipient {
        crate::network::prelock_publication_users_tx(
            &mut tx,
            actor.facility_id,
            actor.user_id,
            &[user],
        )
        .await?;
    }
    verify_clinical(&mut tx, actor).await?;
    let patient: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM patients WHERE facility_id=$1 AND id=$2
         AND record_status='registered' AND vital_status<>'deceased' FOR SHARE",
    )
    .bind(actor.facility_id)
    .bind(scope.patient_id)
    .fetch_optional(&mut *tx)
    .await?;
    if patient.is_none() {
        return Err(HandoverError::NotFound.into());
    }
    let care_context: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM patient_contexts WHERE facility_id=$1 AND patient_id=$2 AND user_id=$3
         ORDER BY id LIMIT 1 FOR SHARE",
    )
    .bind(actor.facility_id)
    .bind(scope.patient_id)
    .bind(actor.user_id)
    .fetch_optional(&mut *tx)
    .await?;
    if care_context.is_none() {
        let own_note: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM clinical_notes WHERE facility_id=$1 AND patient_id=$2 AND created_by_user_id=$3
             ORDER BY id LIMIT 1 FOR SHARE",
        )
        .bind(actor.facility_id)
        .bind(scope.patient_id)
        .bind(actor.user_id)
        .fetch_optional(&mut *tx)
        .await?;
        if own_note.is_none() {
            return Err(OutpatientError::ClinicalAccessRequired.into());
        }
    }
    // Use the existing visit-before-encounter order used by care lifecycle commands.
    let visit_open: bool = sqlx::query_scalar(
        "SELECT v.status='in_consultation' AND EXISTS (
            SELECT 1 FROM clinics c WHERE c.id=v.clinic_id AND c.facility_id=v.facility_id AND c.is_active
         ) FROM visits v WHERE v.facility_id=$1 AND v.patient_id=$2 AND v.id=$3 FOR SHARE OF v",
    )
    .bind(actor.facility_id)
    .bind(scope.patient_id)
    .bind(scope.visit_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(HandoverError::NotFound)?;
    let encounter_open: bool = sqlx::query_scalar(
        "SELECT status='in_progress' FROM encounters
         WHERE facility_id=$1 AND patient_id=$2 AND visit_id=$3 AND id=$4
           AND encounter_type='outpatient' FOR SHARE",
    )
    .bind(actor.facility_id)
    .bind(scope.patient_id)
    .bind(scope.visit_id)
    .bind(scope.encounter_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(HandoverError::NotFound)?;
    if !eligible_nurse(
        &mut tx,
        actor.facility_id,
        scope.encounter_id,
        actor.user_id,
    )
    .await?
    {
        return Err(OutpatientError::AssignmentRequired.into());
    }
    check_deadline(&mut tx, actor).await?;
    Ok((tx, visit_open && encounter_open))
}

#[derive(FromRow)]
struct EvidenceRoot {
    id: Uuid,
    author_user_id: Uuid,
    current_revision: i64,
    status: String,
}

async fn root(
    tx: &mut Tx<'_>,
    facility: Uuid,
    scope: OutpatientHandoverScope,
    id: Uuid,
    write: bool,
) -> anyhow::Result<EvidenceRoot> {
    let lock = if write { " FOR UPDATE" } else { " FOR SHARE" };
    sqlx::query_as(&format!(
        "SELECT id,author_user_id,current_revision,status FROM patient_handovers
         WHERE facility_id=$1 AND patient_id=$2 AND visit_id=$3 AND encounter_id=$4 AND id=$5{lock}",
    ))
    .bind(facility)
    .bind(scope.patient_id)
    .bind(scope.visit_id)
    .bind(scope.encounter_id)
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| HandoverError::NotFound.into())
}

async fn detail_tx(
    tx: &mut Tx<'_>,
    facility: Uuid,
    scope: OutpatientHandoverScope,
    evidence: &EvidenceRoot,
) -> anyhow::Result<OutpatientHandoverDetail> {
    let header = sqlx::query_as::<_, Header>(&format!(
        "{OUTPATIENT_HEADER} WHERE h.facility_id=$1 AND h.id=$2"
    ))
    .bind(facility)
    .bind(evidence.id)
    .fetch_one(&mut **tx)
    .await?
    .scoped(scope)?;
    let current = revision(
        sqlx::query_as::<_, RevisionRow>(&format!(
            "{REVISION} WHERE r.facility_id=$1 AND r.handover_id=$2 AND r.revision=$3",
        ))
        .bind(facility)
        .bind(evidence.id)
        .bind(evidence.current_revision)
        .fetch_one(&mut **tx)
        .await?,
    )?;
    Ok(OutpatientHandoverDetail { header, current })
}

async fn deliver<T>(mut tx: Tx<'_>, actor: &HandoverActor, value: T) -> anyhow::Result<T> {
    check_deadline(&mut tx, actor).await?;
    tx.commit().await?;
    Ok(value)
}

pub async fn list(
    pool: &PgPool,
    mut actor: HandoverActor,
    scope: OutpatientHandoverScope,
    include_voided: bool,
    cursor: Option<WardCursor>,
    limit: i64,
) -> anyhow::Result<Vec<OutpatientHandoverListItem>> {
    let (mut tx, _) = start(pool, &mut actor, scope, None).await?;
    let mut q = QueryBuilder::<Postgres>::new(OUTPATIENT_HEADER);
    q.push(" WHERE h.facility_id=")
        .push_bind(actor.facility_id)
        .push(" AND h.patient_id=")
        .push_bind(scope.patient_id)
        .push(" AND h.visit_id=")
        .push_bind(scope.visit_id)
        .push(" AND h.encounter_id=")
        .push_bind(scope.encounter_id);
    if !include_voided {
        q.push(" AND h.status='recorded'");
    }
    if let Some(cursor) = cursor {
        q.push(" AND (h.created_at,h.id)<(")
            .push_bind(cursor.occurred_at)
            .push(",")
            .push_bind(cursor.id)
            .push(")");
    }
    q.push(" ORDER BY h.created_at DESC,h.id DESC LIMIT ")
        .push_bind(limit.clamp(1, 101));
    let rows = q.build_query_as::<Header>().fetch_all(&mut *tx).await?;
    let result = rows
        .into_iter()
        .map(|row| row.scoped(scope))
        .collect::<anyhow::Result<Vec<_>>>()?;
    deliver(tx, &actor, result).await
}

pub async fn detail(
    pool: &PgPool,
    mut actor: HandoverActor,
    scope: OutpatientHandoverScope,
    id: Uuid,
) -> anyhow::Result<OutpatientHandoverDetail> {
    let (mut tx, _) = start(pool, &mut actor, scope, None).await?;
    let evidence = root(&mut tx, actor.facility_id, scope, id, false).await?;
    let result = detail_tx(&mut tx, actor.facility_id, scope, &evidence).await?;
    deliver(tx, &actor, result).await
}

pub async fn history(
    pool: &PgPool,
    mut actor: HandoverActor,
    scope: OutpatientHandoverScope,
    id: Uuid,
    cursor: Option<WardCursor>,
    limit: i64,
) -> anyhow::Result<Vec<PatientHandoverHistoryItem>> {
    let (mut tx, _) = start(pool, &mut actor, scope, None).await?;
    root(&mut tx, actor.facility_id, scope, id, false).await?;
    let result = history_tx(&mut tx, actor.facility_id, id, cursor, limit).await?;
    deliver(tx, &actor, result).await
}

pub async fn exact_revision(
    pool: &PgPool,
    mut actor: HandoverActor,
    scope: OutpatientHandoverScope,
    id: Uuid,
    revision_id: Uuid,
) -> anyhow::Result<PatientHandoverRevision> {
    let (mut tx, _) = start(pool, &mut actor, scope, None).await?;
    root(&mut tx, actor.facility_id, scope, id, false).await?;
    let result = revision(
        sqlx::query_as::<_, RevisionRow>(&format!(
            "{REVISION} WHERE r.facility_id=$1 AND r.handover_id=$2 AND r.id=$3"
        ))
        .bind(actor.facility_id)
        .bind(id)
        .bind(revision_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(HandoverError::NotFound)?,
    )?;
    deliver(tx, &actor, result).await
}

pub async fn recipients(
    pool: &PgPool,
    mut actor: HandoverActor,
    scope: OutpatientHandoverScope,
    cursor: Option<WardCursor>,
    limit: i64,
) -> anyhow::Result<Vec<HandoverRecipient>> {
    let (mut tx, _) = start(pool, &mut actor, scope, None).await?;
    let mut q = QueryBuilder::<Postgres>::new(
        "SELECT a.id,u.id AS user_id,u.display_name,'Nurse'::text AS role_name,a.created_at AS assigned_at
         FROM encounter_care_team_assignments a JOIN users u ON u.id=a.user_id AND u.is_active
         WHERE a.is_active AND a.role='nurse' AND u.facility_id=",
    );
    q.push_bind(actor.facility_id)
        .push(" AND a.encounter_id=")
        .push_bind(scope.encounter_id);
    if let Some(cursor) = cursor {
        q.push(" AND (a.created_at,a.id)>(")
            .push_bind(cursor.occurred_at)
            .push(",")
            .push_bind(cursor.id)
            .push(")");
    }
    q.push(" ORDER BY a.created_at,a.id LIMIT ")
        .push_bind(limit.clamp(1, 101));
    let rows = q
        .build_query_as::<RecipientRow>()
        .fetch_all(&mut *tx)
        .await?;
    let result = rows
        .into_iter()
        .map(|row| HandoverRecipient {
            id: row.id,
            user_id: row.user_id,
            display_name: row.display_name,
            role_name: row.role_name,
            assigned_at: row.assigned_at,
        })
        .collect();
    deliver(tx, &actor, result).await
}

fn replay(value: serde_json::Value) -> anyhow::Result<OutpatientHandoverReceipt> {
    let mut receipt: OutpatientHandoverReceipt = serde_json::from_value(value)?;
    receipt.replayed = true;
    Ok(receipt)
}

pub async fn receipt(
    pool: &PgPool,
    mut actor: HandoverActor,
    scope: OutpatientHandoverScope,
    key: Uuid,
) -> anyhow::Result<OutpatientHandoverReceipt> {
    let (mut tx, _) = start(pool, &mut actor, scope, None).await?;
    let value: serde_json::Value = sqlx::query_scalar(
        "SELECT c.receipt FROM patient_handover_commands c
         JOIN patient_handovers h ON h.facility_id=c.facility_id AND h.id=c.result_id AND h.patient_id=c.patient_id
         WHERE c.facility_id=$1 AND h.patient_id=$2 AND h.visit_id=$3 AND h.encounter_id=$4
           AND c.actor_user_id=$5 AND c.request_key_hash=$6 AND c.receipt IS NOT NULL",
    ).bind(actor.facility_id).bind(scope.patient_id).bind(scope.visit_id).bind(scope.encounter_id)
        .bind(actor.user_id).bind(digest(key.as_bytes())).fetch_optional(&mut *tx).await?.ok_or(HandoverError::NotFound)?;
    deliver(tx, &actor, replay(value)?).await
}

pub enum Command {
    Record(RecordOutpatientHandoverRequest),
    Amend(Uuid, AmendPatientHandoverRequest),
    Void(Uuid, VoidPatientHandoverRequest),
}

impl Command {
    fn normalize(&mut self) -> anyhow::Result<()> {
        let narrative = match self {
            Self::Record(input) => &mut input.narrative,
            Self::Amend(_, input) => {
                input.reason = reason(&input.reason)?;
                &mut input.narrative
            }
            Self::Void(_, input) => {
                input.reason = reason(&input.reason)?;
                return Ok(());
            }
        };
        *narrative = narrative
            .clone()
            .normalized()
            .map_err(|_| HandoverError::InvalidRequest)?;
        Ok(())
    }
}

pub async fn execute(
    pool: &PgPool,
    mut actor: HandoverActor,
    scope: OutpatientHandoverScope,
    mut command: Command,
) -> anyhow::Result<OutpatientHandoverReceipt> {
    command.normalize()?;
    // The scope is included in the payload digest and never inferred from a returned root.
    let (key, kind, target, target_user, payload) = match &command {
        Command::Record(input) => (
            input.client_request_id,
            "record",
            None,
            input.intended_recipient_user_id,
            serde_json::to_value((scope, input))?,
        ),
        Command::Amend(id, input) => (
            input.client_request_id,
            "amend",
            Some(*id),
            input.intended_recipient_user_id,
            serde_json::to_value((scope, input))?,
        ),
        Command::Void(id, input) => (
            input.client_request_id,
            "void",
            Some(*id),
            None,
            serde_json::to_value((scope, input))?,
        ),
    };
    let (mut tx, can_record) = start(pool, &mut actor, scope, target_user).await?;
    let existing = if let Some(id) = target {
        let root = root(&mut tx, actor.facility_id, scope, id, true).await?;
        if root.author_user_id != actor.user_id {
            return Err(HandoverError::NotAuthor.into());
        }
        Some(root)
    } else {
        None
    };
    if let Some(saved) = reserve_value(
        &mut tx,
        &actor,
        scope.patient_id,
        key,
        kind,
        target,
        &payload,
    )
    .await?
    {
        return deliver(tx, &actor, replay(saved)?).await;
    }
    let (evidence, revision_kind) = match command {
        Command::Record(input) => {
            if !can_record {
                return Err(OutpatientError::VisitClosed.into());
            }
            let id = Uuid::new_v4();
            require_recipient(&mut tx, &actor, scope, input.intended_recipient_user_id).await?;
            sqlx::query("INSERT INTO patient_handovers(id,facility_id,patient_id,visit_id,encounter_id,author_user_id,current_revision,status) VALUES($1,$2,$3,$4,$5,$6,1,'recorded')")
                .bind(id).bind(actor.facility_id).bind(scope.patient_id).bind(scope.visit_id)
                .bind(scope.encounter_id).bind(actor.user_id).execute(&mut *tx).await?;
            append(
                &mut tx,
                &actor,
                id,
                1,
                HandoverRevisionKind::Recorded,
                input.shift_date,
                input.shift_type,
                input.intended_recipient_user_id,
                &input.narrative,
                "",
            )
            .await?;
            (
                EvidenceRoot {
                    id,
                    author_user_id: actor.user_id,
                    current_revision: 1,
                    status: "recorded".into(),
                },
                "recorded",
            )
        }
        Command::Amend(_, input) => {
            let mut current = existing.ok_or(HandoverError::NotFound)?;
            let next = next_version(&current, input.expected_revision)?;
            let previous = detail_tx(&mut tx, actor.facility_id, scope, &current).await?;
            if previous.current.intended_recipient_user_id != input.intended_recipient_user_id {
                require_recipient(&mut tx, &actor, scope, input.intended_recipient_user_id).await?;
            }
            append(
                &mut tx,
                &actor,
                current.id,
                next,
                HandoverRevisionKind::Amended,
                input.shift_date,
                input.shift_type,
                input.intended_recipient_user_id,
                &input.narrative,
                &input.reason,
            )
            .await?;
            current.current_revision = next;
            advance(&mut tx, &actor, &current).await?;
            (current, "amended")
        }
        Command::Void(_, input) => {
            let mut current = existing.ok_or(HandoverError::NotFound)?;
            let next = next_version(&current, input.expected_revision)?;
            let previous = detail_tx(&mut tx, actor.facility_id, scope, &current)
                .await?
                .current;
            append(
                &mut tx,
                &actor,
                current.id,
                next,
                HandoverRevisionKind::Voided,
                previous.shift_date,
                previous.shift_type,
                previous.intended_recipient_user_id,
                &previous.narrative,
                &input.reason,
            )
            .await?;
            current.current_revision = next;
            current.status = "voided".into();
            advance(&mut tx, &actor, &current).await?;
            (current, "voided")
        }
    };
    let receipt = OutpatientHandoverReceipt {
        client_request_id: key,
        handover: detail_tx(&mut tx, actor.facility_id, scope, &evidence).await?,
        replayed: false,
    };
    finish_command(
        &mut tx,
        &actor,
        key,
        evidence.id,
        revision_kind,
        evidence.current_revision,
        &receipt,
    )
    .await?;
    deliver(tx, &actor, receipt).await
}

async fn require_recipient(
    tx: &mut Tx<'_>,
    actor: &HandoverActor,
    scope: OutpatientHandoverScope,
    user: Option<Uuid>,
) -> anyhow::Result<()> {
    if let Some(user) = user {
        if !eligible_nurse(tx, actor.facility_id, scope.encounter_id, user).await? {
            return Err(HandoverError::InvalidRecipient.into());
        }
    }
    Ok(())
}

fn next_version(root: &EvidenceRoot, expected: i64) -> anyhow::Result<i64> {
    if root.status == "voided" {
        return Err(HandoverError::Voided.into());
    }
    if root.current_revision != expected {
        return Err(HandoverError::RevisionChanged.into());
    }
    root.current_revision
        .checked_add(1)
        .ok_or_else(|| HandoverError::InvalidRequest.into())
}

async fn advance(
    tx: &mut Tx<'_>,
    actor: &HandoverActor,
    root: &EvidenceRoot,
) -> anyhow::Result<()> {
    sqlx::query("UPDATE patient_handovers SET current_revision=$3,status=$4,updated_at=clock_timestamp() WHERE facility_id=$1 AND id=$2")
        .bind(actor.facility_id).bind(root.id).bind(root.current_revision).bind(&root.status).execute(&mut **tx).await?;
    Ok(())
}
