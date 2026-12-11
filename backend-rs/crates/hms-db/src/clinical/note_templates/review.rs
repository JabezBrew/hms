use super::{detail, reserve, snapshot, store_receipt};
use crate::clinical::note_records::{
    check_deadline, digest, summary, template_body, title, verify_actor, NoteActor, NoteError,
};
use crate::{codec, PgPool};
use chrono::{DateTime, Utc};
use hms_domain::clinical_notes::*;
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

#[derive(FromRow)]
struct Root {
    current_revision_id: Uuid,
    current_revision: i64,
}

async fn root(
    tx: &mut Transaction<'_, Postgres>,
    actor: &NoteActor,
    id: Uuid,
    writing: bool,
) -> anyhow::Result<Root> {
    let lock = if writing { "FOR UPDATE" } else { "FOR SHARE" };
    sqlx::query_as::<_, Root>(&format!("SELECT current_revision_id,current_revision FROM clinical_note_templates WHERE facility_id=$1 AND id=$2 AND (owner_user_id=$3 OR $4) {lock}"))
        .bind(actor.facility_id).bind(id).bind(actor.user_id).bind(actor.override_ownership)
        .fetch_optional(&mut **tx).await?.ok_or_else(|| NoteError::NotFound.into())
}

#[derive(FromRow)]
struct Row {
    id: Uuid,
    template_id: Uuid,
    base_revision_id: Uuid,
    title: String,
    note_type: String,
    body_template: String,
    is_active: bool,
    change_summary: String,
    created_by_user_id: Uuid,
    created_at: DateTime<Utc>,
    submitted_by_user_id: Option<Uuid>,
    submitted_at: Option<DateTime<Utc>>,
    resolved_by_user_id: Option<Uuid>,
    resolved_at: Option<DateTime<Utc>>,
    resolution: Option<String>,
    published_revision_id: Option<Uuid>,
}

const COLUMNS: &str = "id,template_id,base_revision_id,title,note_type,body_template,is_active,change_summary,created_by_user_id,created_at,submitted_by_user_id,submitted_at,resolved_by_user_id,resolved_at,resolution,published_revision_id";

impl Row {
    fn proposal(self) -> anyhow::Result<NoteTemplateProposal> {
        let status = match self.resolution.as_deref() {
            Some("published") => NoteTemplateReviewStatus::Published,
            Some("withdrawn") => NoteTemplateReviewStatus::Withdrawn,
            None if self.submitted_at.is_some() => NoteTemplateReviewStatus::Submitted,
            None => NoteTemplateReviewStatus::Draft,
            _ => return Err(NoteError::SourceChanged.into()),
        };
        Ok(NoteTemplateProposal {
            id: self.id,
            template_id: self.template_id,
            base_revision_id: self.base_revision_id,
            title: self.title,
            note_type: codec::decode(&self.note_type)?,
            body_template: self.body_template,
            is_active: self.is_active,
            change_summary: self.change_summary,
            status,
            created_by_user_id: self.created_by_user_id,
            created_at: self.created_at,
            submitted_by_user_id: self.submitted_by_user_id,
            submitted_at: self.submitted_at,
            resolved_by_user_id: self.resolved_by_user_id,
            resolved_at: self.resolved_at,
            published_revision_id: self.published_revision_id,
        })
    }
}

async fn open(
    tx: &mut Transaction<'_, Postgres>,
    actor: &NoteActor,
    id: Uuid,
) -> anyhow::Result<Option<NoteTemplateProposal>> {
    let row = sqlx::query_as::<_, Row>(&format!("SELECT {COLUMNS} FROM clinical_note_template_proposals WHERE facility_id=$1 AND template_id=$2 AND resolved_at IS NULL"))
        .bind(actor.facility_id).bind(id).fetch_optional(&mut **tx).await?;
    row.map(Row::proposal).transpose()
}

pub async fn read_review(
    pool: &PgPool,
    mut actor: NoteActor,
    id: Uuid,
) -> anyhow::Result<NoteTemplateReview> {
    let mut tx = pool.begin().await?;
    verify_actor(&mut tx, &mut actor).await?;
    let root = root(&mut tx, &actor, id, false).await?;
    let proposal = open(&mut tx, &actor, id).await?;
    let matching = proposal
        .as_ref()
        .filter(|proposal| proposal.base_revision_id == root.current_revision_id);
    let result = NoteTemplateReview {
        template_id: id,
        current_revision_id: root.current_revision_id,
        can_propose: actor.can_manage && proposal.is_none(),
        can_submit: actor.can_manage
            && matching.is_some_and(|proposal| proposal.status == NoteTemplateReviewStatus::Draft),
        can_publish: actor.can_manage
            && actor.override_ownership
            && matching
                .is_some_and(|proposal| proposal.status == NoteTemplateReviewStatus::Submitted),
        can_withdraw: actor.can_manage && proposal.is_some(),
        open_proposal: proposal,
    };
    check_deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}

pub async fn change_review(
    pool: &PgPool,
    mut actor: NoteActor,
    id: Uuid,
    mut command: NoteTemplateReviewCommand,
) -> anyhow::Result<NoteTemplateReviewReceipt> {
    let (key, kind) = match &mut command {
        NoteTemplateReviewCommand::Propose {
            client_request_id,
            title: value,
            body_template,
            change_summary,
            ..
        } => {
            *value = title(value)?;
            *body_template = template_body(body_template)?;
            *change_summary = summary(change_summary, false)?;
            (*client_request_id, "propose")
        }
        NoteTemplateReviewCommand::Submit {
            client_request_id, ..
        } => (*client_request_id, "submit"),
        NoteTemplateReviewCommand::Publish {
            client_request_id, ..
        } => (*client_request_id, "publish"),
        NoteTemplateReviewCommand::Withdraw {
            client_request_id, ..
        } => (*client_request_id, "withdraw"),
    };
    if !actor.can_manage || (kind == "publish" && !actor.override_ownership) {
        return Err(NoteError::AuthorRequired.into());
    }
    let mut tx = pool.begin().await?;
    verify_actor(&mut tx, &mut actor).await?;
    let root = root(&mut tx, &actor, id, true).await?;
    if let Some(value) = reserve(&mut tx, &actor, key, kind, Some(id), &command).await? {
        let result = replay(value)?;
        check_deadline(&mut tx, &actor).await?;
        tx.commit().await?;
        return Ok(result);
    }
    let current = open(&mut tx, &actor, id).await?;
    let mut published_template = None;
    let row = match command {
        NoteTemplateReviewCommand::Propose {
            base_revision_id,
            title,
            note_type,
            body_template,
            is_active,
            change_summary,
            ..
        } => {
            if current.is_some() || base_revision_id != root.current_revision_id {
                return Err(NoteError::SourceChanged.into());
            }
            sqlx::query_as::<_, Row>(&format!("INSERT INTO clinical_note_template_proposals(id,facility_id,template_id,base_revision_id,title,note_type,body_template,is_active,change_summary,created_by_user_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING {COLUMNS}"))
                .bind(Uuid::new_v4()).bind(actor.facility_id).bind(id).bind(base_revision_id).bind(title)
                .bind(codec::encode(note_type)?).bind(body_template).bind(is_active).bind(change_summary).bind(actor.user_id)
                .fetch_one(&mut *tx).await?
        }
        NoteTemplateReviewCommand::Submit { proposal_id, .. } => {
            current
                .filter(|proposal| {
                    proposal.id == proposal_id
                        && proposal.status == NoteTemplateReviewStatus::Draft
                        && proposal.base_revision_id == root.current_revision_id
                })
                .ok_or(NoteError::SourceChanged)?;
            sqlx::query_as::<_, Row>(&format!("UPDATE clinical_note_template_proposals SET submitted_by_user_id=$3,submitted_at=clock_timestamp() WHERE facility_id=$1 AND id=$2 RETURNING {COLUMNS}"))
                .bind(actor.facility_id).bind(proposal_id).bind(actor.user_id).fetch_one(&mut *tx).await?
        }
        NoteTemplateReviewCommand::Withdraw { proposal_id, .. } => {
            current
                .filter(|proposal| proposal.id == proposal_id)
                .ok_or(NoteError::SourceChanged)?;
            sqlx::query_as::<_, Row>(&format!("UPDATE clinical_note_template_proposals SET resolved_by_user_id=$3,resolved_at=clock_timestamp(),resolution='withdrawn' WHERE facility_id=$1 AND id=$2 RETURNING {COLUMNS}"))
                .bind(actor.facility_id).bind(proposal_id).bind(actor.user_id).fetch_one(&mut *tx).await?
        }
        NoteTemplateReviewCommand::Publish { proposal_id, .. } => {
            let proposal = current
                .filter(|proposal| {
                    proposal.id == proposal_id
                        && proposal.status == NoteTemplateReviewStatus::Submitted
                        && proposal.base_revision_id == root.current_revision_id
                })
                .ok_or(NoteError::SourceChanged)?;
            let revision = Uuid::new_v4();
            let version = root
                .current_revision
                .checked_add(1)
                .ok_or(NoteError::SourceChanged)?;
            sqlx::query("UPDATE clinical_note_templates SET title=$3,note_type=$4,body_template=$5,is_active=$6,current_revision=$7,current_revision_id=$8,updated_at=clock_timestamp() WHERE facility_id=$1 AND id=$2")
                .bind(actor.facility_id).bind(id).bind(proposal.title).bind(codec::encode(proposal.note_type)?)
                .bind(proposal.body_template).bind(proposal.is_active).bind(version).bind(revision).execute(&mut *tx).await?;
            snapshot(
                &mut tx,
                &actor,
                id,
                revision,
                version,
                Some(&proposal.change_summary),
            )
            .await?;
            let mut saved = detail(&mut tx, &actor, id).await?;
            saved.template.can_manage = false;
            published_template = Some(saved);
            sqlx::query_as::<_, Row>(&format!("UPDATE clinical_note_template_proposals SET resolved_by_user_id=$3,resolved_at=clock_timestamp(),resolution='published',published_revision_id=$4 WHERE facility_id=$1 AND id=$2 RETURNING {COLUMNS}"))
                .bind(actor.facility_id).bind(proposal_id).bind(actor.user_id).bind(revision).fetch_one(&mut *tx).await?
        }
    };
    let result = NoteTemplateReviewReceipt {
        client_request_id: key,
        proposal: row.proposal()?,
        published_template,
        replayed: false,
    };
    store_receipt(&mut tx, &actor, key, id, &result).await?;
    sqlx::query("INSERT INTO audit_events(id,facility_id,actor_user_id,request_id,event_type,resource_type,resource_id,metadata) VALUES($1,$2,$3,$4,$5,'clinical_note_template',$6,$7)")
        .bind(Uuid::new_v4()).bind(actor.facility_id).bind(actor.user_id).bind(&actor.request_id)
        .bind(format!("clinical.note_template.review.{kind}")).bind(id)
        .bind(serde_json::json!({"proposal_id": result.proposal.id, "published_revision_id": result.proposal.published_revision_id}))
        .execute(&mut *tx).await?;
    check_deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}

fn replay(value: serde_json::Value) -> anyhow::Result<NoteTemplateReviewReceipt> {
    let mut result: NoteTemplateReviewReceipt = serde_json::from_value(value)?;
    result.replayed = true;
    Ok(result)
}

pub async fn review_receipt(
    pool: &PgPool,
    mut actor: NoteActor,
    key: Uuid,
) -> anyhow::Result<NoteTemplateReviewReceipt> {
    let mut tx = pool.begin().await?;
    verify_actor(&mut tx, &mut actor).await?;
    let value = sqlx::query_scalar("SELECT c.receipt FROM clinical_note_template_commands c JOIN clinical_note_templates t ON t.facility_id=c.facility_id AND t.id=c.result_id WHERE c.facility_id=$1 AND c.actor_user_id=$2 AND c.request_key_hash=$3 AND c.receipt IS NOT NULL AND c.command_kind IN ('propose','submit','publish','withdraw') AND (t.owner_user_id=$2 OR $4)")
        .bind(actor.facility_id).bind(actor.user_id).bind(digest(key.as_bytes())).bind(actor.override_ownership)
        .fetch_optional(&mut *tx).await?.ok_or(NoteError::NotFound)?;
    let result = replay(value)?;
    check_deadline(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(result)
}
