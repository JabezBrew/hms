use axum::{
    extract::{Path, Query, State},
    http::header::CACHE_CONTROL,
    Json,
};
use hms_domain::{care::CursorListQuery, charting::*};
use uuid::Uuid;

use crate::{
    error::{ApiError, ApiErrorResponse},
    extractors::NetworkContext,
    response::{ListResponse, ObjectResponse},
    state::AppState,
};

#[utoipa::path(
    get,
    path = "/api/v2/clinical/configured-chart-templates",
    operation_id = "getConfiguredChartTemplates",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(CursorListQuery),
    responses(
        (status = 200, body = ListResponse<ChartTemplateChoice>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn templates(
    State(state): State<AppState>,
    network: NetworkContext,
    query: Result<Query<CursorListQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<ListResponse<ChartTemplateChoice>>, ApiError> {
    Ok(Json(
        state
            .clinical_service()
            .configured_chart_templates(
                &network.context,
                network.authorization_deadline,
                super::clinical_notes::query(query)?,
            )
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v2/clinical/configured-chart-templates/{id}",
    operation_id = "getConfiguredChartTemplate",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Chart resource ID")),
    responses(
        (status = 200, body = ObjectResponse<PublishedChartTemplate>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn template(
    State(state): State<AppState>,
    network: NetworkContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<PublishedChartTemplate>>, ApiError> {
    Ok(Json(
        state
            .clinical_service()
            .configured_chart_template(&network.context, network.authorization_deadline, id, None)
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v2/clinical/configured-chart-templates/{id}/versions/{version}",
    operation_id = "getConfiguredChartTemplateVersion",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Chart resource ID"), ("version" = i32, Path, description = "Published version")),
    responses(
        (status = 200, body = ObjectResponse<PublishedChartTemplate>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn version(
    State(state): State<AppState>,
    network: NetworkContext,
    Path((id, version)): Path<(Uuid, i32)>,
) -> Result<Json<ObjectResponse<PublishedChartTemplate>>, ApiError> {
    Ok(Json(
        state
            .clinical_service()
            .configured_chart_template(
                &network.context,
                network.authorization_deadline,
                id,
                Some(version),
            )
            .await?,
    ))
}

#[utoipa::path(
    put,
    path = "/api/v2/clinical/configured-chart-templates/{id}",
    operation_id = "putConfiguredChartTemplate",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(("id" = Uuid, Path, description = "Chart resource ID")),
    request_body = PublishChartTemplate,
    responses(
        (status = 200, body = ObjectResponse<PublishedChartTemplate>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn publish(
    State(state): State<AppState>,
    network: NetworkContext,
    Path(id): Path<Uuid>,
    Json(input): Json<PublishChartTemplate>,
) -> Result<Json<ObjectResponse<PublishedChartTemplate>>, ApiError> {
    Ok(Json(
        state
            .clinical_service()
            .publish_configured_chart(&network.context, network.authorization_deadline, id, input)
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/{patient_id}/clinical/configured-charts",
    operation_id = "getConfiguredChartAssignments",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(("patient_id" = Uuid, Path, description = "Patient ID"), ChartAssignmentsQuery),
    responses(
        (status = 200, body = ListResponse<ChartAssignmentChoice>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn assignments(
    State(state): State<AppState>,
    network: NetworkContext,
    Path(patient_id): Path<Uuid>,
    query: Result<Query<ChartAssignmentsQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<ListResponse<ChartAssignmentChoice>>, ApiError> {
    Ok(Json(
        state
            .clinical_service()
            .configured_chart_assignments(
                &network.context,
                network.authorization_deadline,
                patient_id,
                super::clinical_notes::query(query)?,
            )
            .await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v2/patients/{patient_id}/clinical/configured-charts",
    operation_id = "postConfiguredChartAssignment",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(("patient_id" = Uuid, Path, description = "Patient ID")),
    request_body = AssignChart,
    responses(
        (status = 200, body = ObjectResponse<ChartAssignment>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn assign(
    State(state): State<AppState>,
    network: NetworkContext,
    Path(patient_id): Path<Uuid>,
    Json(input): Json<AssignChart>,
) -> Result<Json<ObjectResponse<ChartAssignment>>, ApiError> {
    Ok(Json(
        state
            .clinical_service()
            .assign_configured_chart(
                &network.context,
                network.authorization_deadline,
                patient_id,
                input,
            )
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/{patient_id}/clinical/configured-charts/{id}",
    operation_id = "getConfiguredChartAssignment",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(("patient_id" = Uuid, Path, description = "Patient ID"), ("id" = Uuid, Path, description = "Chart resource ID")),
    responses(
        (status = 200, body = ObjectResponse<ChartAssignment>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn assignment(
    State(state): State<AppState>,
    network: NetworkContext,
    Path((patient_id, id)): Path<(Uuid, Uuid)>,
) -> Result<
    (
        [(axum::http::header::HeaderName, &'static str); 1],
        Json<ObjectResponse<ChartAssignment>>,
    ),
    ApiError,
> {
    let result = state
        .clinical_service()
        .configured_chart_assignment(
            &network.context,
            network.authorization_deadline,
            patient_id,
            id,
        )
        .await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(result)))
}

#[utoipa::path(
    patch,
    path = "/api/v2/patients/{patient_id}/clinical/configured-charts/{id}",
    operation_id = "patchConfiguredChartAssignment",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(("patient_id" = Uuid, Path, description = "Patient ID"), ("id" = Uuid, Path, description = "Chart resource ID")),
    request_body = ChangeChartAssignment,
    responses(
        (status = 200, body = ObjectResponse<ChartAssignment>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn change_assignment(
    State(state): State<AppState>,
    network: NetworkContext,
    Path((patient_id, id)): Path<(Uuid, Uuid)>,
    Json(input): Json<ChangeChartAssignment>,
) -> Result<
    (
        [(axum::http::header::HeaderName, &'static str); 1],
        Json<ObjectResponse<ChartAssignment>>,
    ),
    ApiError,
> {
    let result = state
        .clinical_service()
        .change_configured_chart_assignment(
            &network.context,
            network.authorization_deadline,
            patient_id,
            id,
            input,
        )
        .await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(result)))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/{patient_id}/clinical/configured-charts/command-requests/{kind}/{request_id}",
    operation_id = "getConfiguredChartCommandReceipt",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(
        ("patient_id" = Uuid, Path, description = "Patient ID"),
        ("kind" = ChartCommandKind, Path, description = "Original command kind"),
        ("request_id" = Uuid, Path, description = "Original request ID")
    ),
    responses(
        (status = 200, body = ObjectResponse<ChartCommandReceipt>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn command_receipt(
    State(state): State<AppState>,
    network: NetworkContext,
    Path((patient, kind, request)): Path<(Uuid, ChartCommandKind, Uuid)>,
) -> Result<
    (
        [(axum::http::header::HeaderName, &'static str); 1],
        Json<ObjectResponse<ChartCommandReceipt>>,
    ),
    ApiError,
> {
    let result = state
        .clinical_service()
        .configured_chart_command_receipt(
            &network.context,
            network.authorization_deadline,
            patient,
            kind,
            request,
        )
        .await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(result)))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/{patient_id}/clinical/configured-charts/{id}/observations",
    operation_id = "getConfiguredChartObservations",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(("patient_id" = Uuid, Path, description = "Patient ID"), ("id" = Uuid, Path, description = "Chart resource ID"), CursorListQuery),
    responses(
        (status = 200, body = ListResponse<ChartObservation>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn observations(
    State(state): State<AppState>,
    network: NetworkContext,
    Path((patient_id, id)): Path<(Uuid, Uuid)>,
    query: Result<Query<CursorListQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<ListResponse<ChartObservation>>, ApiError> {
    Ok(Json(
        state
            .clinical_service()
            .configured_chart_observations(
                &network.context,
                network.authorization_deadline,
                patient_id,
                id,
                super::clinical_notes::query(query)?,
            )
            .await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v2/patients/{patient_id}/clinical/configured-charts/{id}/observations",
    operation_id = "postConfiguredChartObservation",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(("patient_id" = Uuid, Path, description = "Patient ID"), ("id" = Uuid, Path, description = "Chart resource ID")),
    request_body = RecordChartObservation,
    responses(
        (status = 200, body = ObjectResponse<ChartObservation>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn record_observation(
    State(state): State<AppState>,
    network: NetworkContext,
    Path((patient_id, id)): Path<(Uuid, Uuid)>,
    Json(input): Json<observation_wire::ExactObservationInput>,
) -> Result<Json<ObjectResponse<ChartObservation>>, ApiError> {
    Ok(Json(
        state
            .clinical_service()
            .record_configured_chart_observation(
                &network.context,
                network.authorization_deadline,
                patient_id,
                id,
                input.0,
            )
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v2/patients/{patient_id}/clinical/configured-charts/{id}/trend",
    operation_id = "getConfiguredChartTrend",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(("patient_id" = Uuid, Path, description = "Patient ID"), ("id" = Uuid, Path, description = "Chart resource ID"), ChartTrendQuery),
    responses(
        (status = 200, body = ListResponse<ChartTrendPoint>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn trend(
    State(state): State<AppState>,
    network: NetworkContext,
    Path((patient_id, id)): Path<(Uuid, Uuid)>,
    query: Result<Query<ChartTrendQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<ListResponse<ChartTrendPoint>>, ApiError> {
    Ok(Json(
        state
            .clinical_service()
            .configured_chart_trend(
                &network.context,
                network.authorization_deadline,
                patient_id,
                id,
                super::clinical_notes::query(query)?,
            )
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v2/clinical/configured-chart-templates/publication-requests/{request_id}",
    operation_id = "getConfiguredChartPublicationReceipt",
    tag = "clinical",
    security(("bearerAuth" = [])),
    params(("request_id" = Uuid, Path, description = "Original publication request ID")),
    responses(
        (status = 200, body = ObjectResponse<ChartTemplatePublicationReceipt>),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse)
    )
)]
pub async fn publication_receipt(
    State(state): State<AppState>,
    network: NetworkContext,
    Path(request_id): Path<Uuid>,
) -> Result<Json<ObjectResponse<ChartTemplatePublicationReceipt>>, ApiError> {
    Ok(Json(
        state
            .clinical_service()
            .configured_chart_publication_receipt(
                &network.context,
                network.authorization_deadline,
                request_id,
            )
            .await?,
    ))
}
