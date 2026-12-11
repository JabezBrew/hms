use crate::{
    error::{ApiError, ApiErrorResponse},
    extractors::RequestContext,
    response::{ListResponse, ObjectResponse},
    services::appointment_series as service,
    state::AppState,
};
use axum::{
    extract::{Path, Query, State},
    http::header::CACHE_CONTROL,
    response::IntoResponse,
    Json,
};
use hms_domain::appointment_series::*;
use uuid::Uuid;

#[utoipa::path(get,path="/api/v2/scheduling/appointment-series/recurrence-preview",operation_id="getSchedulingAppointmentSeriesRecurrencePreview",tag="scheduling",security(("bearerAuth"=[])),params(AppointmentSeriesRecurrenceRequest),responses((status=200,body=ObjectResponse<AppointmentSeriesRecurrencePreview>),(status=400,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn preview_recurrence(
    State(s): State<AppState>,
    RequestContext(ctx): RequestContext,
    Query(rule): Query<AppointmentSeriesRecurrenceRequest>,
) -> Result<Json<ObjectResponse<AppointmentSeriesRecurrencePreview>>, ApiError> {
    Ok(Json(service::preview_recurrence(&s, &ctx, rule).await?))
}

#[utoipa::path(post,path="/api/v2/scheduling/appointment-series",operation_id="postSchedulingAppointmentSeries",tag="scheduling",security(("bearerAuth"=[])),request_body=CreateAppointmentSeriesRequest,responses((status=200,body=ObjectResponse<AppointmentSeriesDetail>),(status=400,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn create(
    State(s): State<AppState>,
    RequestContext(ctx): RequestContext,
    Json(data): Json<CreateAppointmentSeriesRequest>,
) -> Result<Json<ObjectResponse<AppointmentSeriesDetail>>, ApiError> {
    Ok(Json(service::create(&s, &ctx, data).await?))
}
#[utoipa::path(get,path="/api/v2/scheduling/appointment-series",operation_id="getSchedulingAppointmentSeries",tag="scheduling",security(("bearerAuth"=[])),params(AppointmentSeriesListQuery),responses((status=200,body=ListResponse<AppointmentSeriesListItem>),(status=403,body=ApiErrorResponse)))]
pub async fn list(
    State(s): State<AppState>,
    RequestContext(ctx): RequestContext,
    Query(data): Query<AppointmentSeriesListQuery>,
) -> Result<Json<ListResponse<AppointmentSeriesListItem>>, ApiError> {
    Ok(Json(service::list(&s, &ctx, data).await?))
}
#[utoipa::path(get,path="/api/v2/scheduling/appointment-series/{id}",operation_id="getSchedulingAppointmentSeriesById",tag="scheduling",security(("bearerAuth"=[])),params(("id"=Uuid,Path)),responses((status=200,body=ObjectResponse<AppointmentSeriesDetail>),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse)))]
pub async fn get(
    State(s): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<AppointmentSeriesDetail>>, ApiError> {
    Ok(Json(service::get(&s, &ctx, id).await?))
}
#[utoipa::path(get,path="/api/v2/scheduling/appointment-series/requests/{client_request_id}",operation_id="getSchedulingAppointmentSeriesByRequest",tag="scheduling",security(("bearerAuth"=[])),params(("client_request_id"=Uuid,Path)),responses((status=200,body=ObjectResponse<AppointmentSeriesDetail>),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse)))]
pub async fn by_request(
    State(s): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<AppointmentSeriesDetail>>, ApiError> {
    Ok(Json(service::by_request(&s, &ctx, id).await?))
}
#[utoipa::path(post,path="/api/v2/scheduling/appointment-series/{id}/cancel-future",operation_id="postSchedulingAppointmentSeriesCancelFuture",tag="scheduling",security(("bearerAuth"=[])),params(("id"=Uuid,Path)),request_body=CancelFutureAppointmentsRequest,responses((status=200,body=ObjectResponse<AppointmentSeriesCancellationReceipt>),(status=400,body=ApiErrorResponse),(status=403,body=ApiErrorResponse),(status=404,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn cancel_future(
    State(s): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(id): Path<Uuid>,
    Json(data): Json<CancelFutureAppointmentsRequest>,
) -> Result<Json<ObjectResponse<AppointmentSeriesCancellationReceipt>>, ApiError> {
    Ok(Json(service::cancel_future(&s, &ctx, id, data).await?))
}

#[utoipa::path(get,path="/api/v2/scheduling/appointment-series/automation",operation_id="getAppointmentSeriesAutomation",tag="scheduling",security(("bearerAuth"=[])),responses((status=200,body=ObjectResponse<AppointmentSeriesAutomation>),(status=403,body=ApiErrorResponse)))]
pub async fn get_automation(
    State(s): State<AppState>,
    RequestContext(ctx): RequestContext,
) -> Result<Json<ObjectResponse<AppointmentSeriesAutomation>>, ApiError> {
    Ok(Json(service::get_automation(&s, &ctx).await?))
}

#[utoipa::path(put,path="/api/v2/scheduling/appointment-series/automation",operation_id="putAppointmentSeriesAutomation",tag="scheduling",security(("bearerAuth"=[])),request_body=UpdateAppointmentSeriesAutomation,responses((status=200,body=ObjectResponse<AppointmentSeriesAutomation>),(status=403,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn put_automation(
    State(s): State<AppState>,
    RequestContext(ctx): RequestContext,
    Json(input): Json<UpdateAppointmentSeriesAutomation>,
) -> Result<Json<ObjectResponse<AppointmentSeriesAutomation>>, ApiError> {
    Ok(Json(service::put_automation(&s, &ctx, input).await?))
}

#[utoipa::path(get,path="/api/v2/scheduling/appointment-series/schedules",operation_id="getAppointmentSeriesSchedules",tag="scheduling",security(("bearerAuth"=[])),params(AppointmentSeriesScheduleListQuery),responses((status=200,body=ListResponse<AppointmentSeriesSchedule>),(status=403,body=ApiErrorResponse)))]
pub async fn list_schedules(
    State(s): State<AppState>,
    RequestContext(ctx): RequestContext,
    Query(input): Query<AppointmentSeriesScheduleListQuery>,
) -> Result<Json<ListResponse<AppointmentSeriesSchedule>>, ApiError> {
    Ok(Json(service::list_schedules(&s, &ctx, input).await?))
}

#[utoipa::path(post,path="/api/v2/scheduling/appointment-series/schedules",operation_id="postAppointmentSeriesSchedule",tag="scheduling",security(("bearerAuth"=[])),request_body=CreateAppointmentSeriesScheduleRequest,responses((status=200,body=ObjectResponse<AppointmentSeriesSchedule>),(status=403,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn create_schedule(
    State(s): State<AppState>,
    RequestContext(ctx): RequestContext,
    Json(input): Json<CreateAppointmentSeriesScheduleRequest>,
) -> Result<Json<ObjectResponse<AppointmentSeriesSchedule>>, ApiError> {
    Ok(Json(service::create_schedule(&s, &ctx, input).await?))
}

#[utoipa::path(
    get,
    path = "/api/v2/scheduling/appointment-series/schedules/requests/{client_request_id}",
    operation_id = "getAppointmentSeriesScheduleByRequest",
    tag = "scheduling",
    security(("bearerAuth" = [])),
    params(("client_request_id" = Uuid, Path), AppointmentSeriesScheduleReceiptQuery),
    responses(
        (status = 200, body = ObjectResponse<AppointmentSeriesScheduleReceipt>),
        (status = 400, body = ApiErrorResponse),
        (status = 401, body = ApiErrorResponse),
        (status = 403, body = ApiErrorResponse),
        (status = 404, body = ApiErrorResponse),
        (status = 409, body = ApiErrorResponse),
    )
)]
pub async fn schedule_by_request(
    State(s): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(client_request_id): Path<Uuid>,
    Query(input): Query<AppointmentSeriesScheduleReceiptQuery>,
) -> impl IntoResponse {
    let result = service::schedule_by_request(&s, &ctx, client_request_id, input.patient_id)
        .await
        .map(Json);
    ([(CACHE_CONTROL, "no-store")], result)
}

#[utoipa::path(post,path="/api/v2/scheduling/appointment-series/schedules/{id}/revoke",operation_id="postAppointmentSeriesScheduleRevoke",tag="scheduling",security(("bearerAuth"=[])),params(("id"=Uuid,Path)),responses((status=200,body=ObjectResponse<AppointmentSeriesSchedule>),(status=403,body=ApiErrorResponse),(status=409,body=ApiErrorResponse)))]
pub async fn revoke_schedule(
    State(s): State<AppState>,
    RequestContext(ctx): RequestContext,
    Path(id): Path<Uuid>,
) -> Result<Json<ObjectResponse<AppointmentSeriesSchedule>>, ApiError> {
    Ok(Json(service::revoke_schedule(&s, &ctx, id).await?))
}
