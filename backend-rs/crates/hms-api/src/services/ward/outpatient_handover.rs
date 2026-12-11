use super::patient_handover as handover;
use crate::{
    cursor_list,
    error::ApiError,
    extractors::NetworkContext,
    response::{object, ListResponse, ObjectResponse},
    state::AppState,
};
use hms_db::ward::patient_handover::{outpatient as repo, HandoverActor, HandoverError};
use hms_domain::{
    auth::PatientDataVisibility,
    deployment::PermissionCode,
    outpatient_handover::*,
    patient_handover::{HandoverRecipient, PatientHandoverHistoryItem, PatientHandoverRevision},
};
use uuid::Uuid;

fn denied() -> ApiError {
    ApiError::forbidden(
        "outpatient_handover_access_denied",
        "Current ordinary full clinical access is required for outpatient handover.",
    )
}

fn access(state: &AppState, network: &NetworkContext) -> Result<HandoverActor, ApiError> {
    let ctx = &network.context;
    hms_access::require_chronicle_read_access(ctx, state.facility_id()).map_err(|_| denied())?;
    hms_access::require_patient_workflow_access(
        ctx,
        state.facility_id(),
        PermissionCode::NursingTaskManage,
    )
    .map_err(|_| denied())?;
    if !ctx.has_patient_visibility(PatientDataVisibility::FullClinical) {
        return Err(denied());
    }
    Ok(handover::actor(ctx, network.authorization_deadline))
}

fn error(err: anyhow::Error) -> ApiError {
    match err.downcast_ref::<repo::OutpatientError>() {
        Some(repo::OutpatientError::ClinicalAccessRequired) => denied(),
        Some(repo::OutpatientError::AssignmentRequired) => ApiError::forbidden(
            "outpatient_handover_assignment_required",
            "A current nursing assignment to this encounter is required.",
        ),
        Some(repo::OutpatientError::VisitClosed) => ApiError::conflict(
            "outpatient_handover_consultation_closed",
            "Start a handover during an active outpatient consultation.",
        ),
        None if err.downcast_ref() == Some(&HandoverError::InvalidRecipient) => ApiError::conflict(
            "handover_recipient_changed",
            "Choose a current nurse on this encounter’s care team.",
        ),
        None => handover::error(err),
    }
}

pub async fn list(
    state: &AppState,
    net: &NetworkContext,
    query: OutpatientHandoverPageQuery,
) -> Result<ListResponse<OutpatientHandoverListItem>, ApiError> {
    let actor = access(state, net)?;
    let page = handover::page(query.cursor.as_deref(), query.limit)?;
    let limit = page.fetch_limit();
    let rows = repo::list(
        state.db_pool(),
        actor,
        query.scope(),
        query.include_voided.unwrap_or(false),
        page.cursor,
        limit,
    )
    .await
    .map_err(error)?;
    Ok(cursor_list::page_response(rows, page.limit, |row| {
        cursor_list::encode_cursor(row.created_at, row.id)
    }))
}

pub async fn detail(
    state: &AppState,
    net: &NetworkContext,
    scope: OutpatientHandoverScope,
    id: Uuid,
) -> Result<ObjectResponse<OutpatientHandoverDetail>, ApiError> {
    Ok(object(
        repo::detail(state.db_pool(), access(state, net)?, scope, id)
            .await
            .map_err(error)?,
    ))
}

pub async fn history(
    state: &AppState,
    net: &NetworkContext,
    query: OutpatientHandoverPageQuery,
    id: Uuid,
) -> Result<ListResponse<PatientHandoverHistoryItem>, ApiError> {
    let actor = access(state, net)?;
    let page = handover::page(query.cursor.as_deref(), query.limit)?;
    let limit = page.fetch_limit();
    let rows = repo::history(
        state.db_pool(),
        actor,
        query.scope(),
        id,
        page.cursor,
        limit,
    )
    .await
    .map_err(error)?;
    Ok(cursor_list::page_response(rows, page.limit, |row| {
        cursor_list::encode_cursor(row.recorded_at, row.id)
    }))
}

pub async fn revision(
    state: &AppState,
    net: &NetworkContext,
    scope: OutpatientHandoverScope,
    id: Uuid,
    revision_id: Uuid,
) -> Result<ObjectResponse<PatientHandoverRevision>, ApiError> {
    Ok(object(
        repo::exact_revision(state.db_pool(), access(state, net)?, scope, id, revision_id)
            .await
            .map_err(error)?,
    ))
}

pub async fn recipients(
    state: &AppState,
    net: &NetworkContext,
    query: OutpatientHandoverPageQuery,
) -> Result<ListResponse<HandoverRecipient>, ApiError> {
    let actor = access(state, net)?;
    let page = handover::page(query.cursor.as_deref(), query.limit)?;
    let limit = page.fetch_limit();
    let rows = repo::recipients(state.db_pool(), actor, query.scope(), page.cursor, limit)
        .await
        .map_err(error)?;
    Ok(cursor_list::page_response(rows, page.limit, |row| {
        cursor_list::encode_cursor(row.assigned_at, row.id)
    }))
}

pub async fn receipt(
    state: &AppState,
    net: &NetworkContext,
    scope: OutpatientHandoverScope,
    id: Uuid,
) -> Result<ObjectResponse<OutpatientHandoverReceipt>, ApiError> {
    Ok(object(
        repo::receipt(state.db_pool(), access(state, net)?, scope, id)
            .await
            .map_err(error)?,
    ))
}

pub async fn execute(
    state: &AppState,
    net: &NetworkContext,
    scope: OutpatientHandoverScope,
    command: repo::Command,
) -> Result<ObjectResponse<OutpatientHandoverReceipt>, ApiError> {
    hms_access::require_offsite_write_allowed(&net.context).map_err(ApiError::from)?;
    Ok(object(
        repo::execute(state.db_pool(), access(state, net)?, scope, command)
            .await
            .map_err(error)?,
    ))
}
