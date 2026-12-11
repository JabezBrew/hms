use super::medication_access::actor;
use super::*;
use hms_db::clinical::{charting as charts, medication_access as chart_access};
use hms_domain::charting::*;

fn map_error(error: anyhow::Error) -> ApiError {
    if let Some(error) = ApiError::network_publication(&error) {
        return error;
    }
    if error.is::<chart_access::MedicationAccessError>() {
        return ApiError::forbidden(
            "configured_chart_access_denied",
            "Current access to this chart is required.",
        );
    }
    match error.downcast_ref::<charts::ChartError>() {
        Some(charts::ChartError::Missing) => ApiError::not_found(
            "configured_chart_not_found",
            "The selected chart or care context was not found.",
        ),
        Some(charts::ChartError::Conflict) => ApiError::conflict(
            "configured_chart_changed",
            "Review the current chart before continuing.",
        ),
        Some(charts::ChartError::Invalid(message)) => {
            ApiError::bad_request("invalid_configured_chart", *message)
        }
        None => ApiError::conflict(
            "configured_chart_unconfirmed",
            "The chart request could not be confirmed. Review current access and the saved chart.",
        ),
    }
}

fn require_patient_read(ctx: &hms_access::RequestContext, facility: Uuid) -> Result<(), ApiError> {
    visibility::full(ctx)?;
    hms_access::require_chronicle_read_access(ctx, facility).map_err(ApiError::from)
}

fn assignment_scope(query: &ChartAssignmentsQuery) -> Result<charts::AssignmentScope, ApiError> {
    use charts::AssignmentScope as Scope;
    match (
        query.encounter_id,
        query.admission_id,
        query.all_history.unwrap_or(false),
    ) {
        (None, None, false) => Ok(Scope::Patient),
        (Some(id), None, false) => Ok(Scope::Encounter(id)),
        (None, Some(id), false) => Ok(Scope::Admission(id)),
        (None, None, true) => Ok(Scope::All),
        _ => Err(ApiError::bad_request(
            "invalid_chart_scope",
            "Choose exactly one chart history scope.",
        )),
    }
}

impl ClinicalService {
    pub async fn configured_chart_templates(
        &self,
        ctx: &hms_access::RequestContext,
        deadline: DateTime<Utc>,
        query: CursorListQuery,
    ) -> Result<ListResponse<ChartTemplateChoice>, ApiError> {
        require_clinical_list_access(ctx, self.facility_id())?;
        let page = page_request(query)?;
        let limit = page.fetch_limit();
        let can_manage = require_template_write_access(ctx, self.facility_id()).is_ok();
        let rows = charts::list_templates(
            self.pool(),
            actor(ctx, deadline),
            page.cursor,
            limit,
            !can_manage,
        )
        .await
        .map_err(map_error)?;
        Ok(page_response(rows, page.limit, |row| {
            encode_cursor(row.published_at, row.id)
        }))
    }

    pub async fn configured_chart_template(
        &self,
        ctx: &hms_access::RequestContext,
        deadline: DateTime<Utc>,
        id: Uuid,
        version: Option<i32>,
    ) -> Result<ObjectResponse<PublishedChartTemplate>, ApiError> {
        require_template_write_access(ctx, self.facility_id())?;
        let row = charts::get_template(self.pool(), actor(ctx, deadline), id, version)
            .await
            .map_err(map_error)?;
        Ok(object(row))
    }

    pub async fn configured_chart_publication_receipt(
        &self,
        ctx: &hms_access::RequestContext,
        deadline: DateTime<Utc>,
        request: Uuid,
    ) -> Result<ObjectResponse<ChartTemplatePublicationReceipt>, ApiError> {
        require_template_write_access(ctx, self.facility_id())?;
        let row = charts::publication_receipt(self.pool(), actor(ctx, deadline), request)
            .await
            .map_err(map_error)?;
        Ok(object(row))
    }

    pub async fn publish_configured_chart(
        &self,
        ctx: &hms_access::RequestContext,
        deadline: DateTime<Utc>,
        id: Uuid,
        input: PublishChartTemplate,
    ) -> Result<ObjectResponse<PublishedChartTemplate>, ApiError> {
        require_template_write_access(ctx, self.facility_id())?;
        let row = charts::publish(self.pool(), actor(ctx, deadline), id, input)
            .await
            .map_err(map_error)?;
        Ok(object(row))
    }

    pub async fn configured_chart_assignments(
        &self,
        ctx: &hms_access::RequestContext,
        deadline: DateTime<Utc>,
        patient: Uuid,
        query: ChartAssignmentsQuery,
    ) -> Result<ListResponse<ChartAssignmentChoice>, ApiError> {
        require_patient_read(ctx, self.facility_id())?;
        let scope = assignment_scope(&query)?;
        let page = page_request(CursorListQuery {
            cursor: query.cursor,
            limit: query.limit,
        })?;
        let limit = page.fetch_limit();
        let rows = charts::list_assignments(
            self.pool(),
            actor(ctx, deadline),
            patient,
            scope,
            page.cursor,
            limit,
        )
        .await
        .map_err(map_error)?;
        Ok(page_response(rows, page.limit, |row| {
            encode_cursor(row.created_at, row.id)
        }))
    }

    pub async fn configured_chart_assignment(
        &self,
        ctx: &hms_access::RequestContext,
        deadline: DateTime<Utc>,
        patient: Uuid,
        id: Uuid,
    ) -> Result<ObjectResponse<ChartAssignment>, ApiError> {
        require_patient_read(ctx, self.facility_id())?;
        Ok(object(
            charts::get_assignment(self.pool(), actor(ctx, deadline), patient, id)
                .await
                .map_err(map_error)?,
        ))
    }

    pub async fn assign_configured_chart(
        &self,
        ctx: &hms_access::RequestContext,
        deadline: DateTime<Utc>,
        patient: Uuid,
        input: AssignChart,
    ) -> Result<ObjectResponse<ChartAssignment>, ApiError> {
        require_patient_read(ctx, self.facility_id())?;
        require_clinical_write_access(ctx, self.facility_id())?;
        Ok(object(
            charts::assign(self.pool(), actor(ctx, deadline), patient, input)
                .await
                .map_err(map_error)?,
        ))
    }

    pub async fn change_configured_chart_assignment(
        &self,
        ctx: &hms_access::RequestContext,
        deadline: DateTime<Utc>,
        patient: Uuid,
        id: Uuid,
        input: ChangeChartAssignment,
    ) -> Result<ObjectResponse<ChartAssignment>, ApiError> {
        require_patient_read(ctx, self.facility_id())?;
        require_clinical_write_access(ctx, self.facility_id())?;
        Ok(object(
            charts::change_assignment(self.pool(), actor(ctx, deadline), patient, id, input)
                .await
                .map_err(map_error)?,
        ))
    }

    pub async fn configured_chart_command_receipt(
        &self,
        ctx: &hms_access::RequestContext,
        deadline: DateTime<Utc>,
        patient: Uuid,
        kind: ChartCommandKind,
        request: Uuid,
    ) -> Result<ObjectResponse<ChartCommandReceipt>, ApiError> {
        require_patient_read(ctx, self.facility_id())?;
        require_clinical_write_access(ctx, self.facility_id())?;
        Ok(object(
            charts::command_receipt(self.pool(), actor(ctx, deadline), patient, kind, request)
                .await
                .map_err(|error| {
                    let error = map_error(error);
                    if error.code == "configured_chart_unconfirmed" {
                        ApiError::conflict(
                            "configured_chart_receipt_unavailable",
                            "The saved chart change could not be loaded.",
                        )
                    } else {
                        error
                    }
                })?,
        ))
    }

    pub async fn configured_chart_observations(
        &self,
        ctx: &hms_access::RequestContext,
        deadline: DateTime<Utc>,
        patient: Uuid,
        id: Uuid,
        query: CursorListQuery,
    ) -> Result<ListResponse<ChartObservation>, ApiError> {
        require_patient_read(ctx, self.facility_id())?;
        let page = page_request(query)?;
        let limit = page.fetch_limit();
        let rows = charts::list_observations(
            self.pool(),
            actor(ctx, deadline),
            patient,
            id,
            page.cursor,
            limit,
        )
        .await
        .map_err(map_error)?;
        Ok(page_response(rows, page.limit, |row| {
            encode_cursor(row.measured_at, row.id)
        }))
    }

    pub async fn record_configured_chart_observation(
        &self,
        ctx: &hms_access::RequestContext,
        deadline: DateTime<Utc>,
        patient: Uuid,
        id: Uuid,
        input: RecordChartObservation,
    ) -> Result<ObjectResponse<ChartObservation>, ApiError> {
        require_patient_read(ctx, self.facility_id())?;
        require_clinical_write_access(ctx, self.facility_id())?;
        let row = charts::record_observation(self.pool(), actor(ctx, deadline), patient, id, input)
            .await
            .map_err(map_error)?;
        self.state.invalidate_ward_board_cache();
        Ok(object(row))
    }

    pub async fn configured_chart_trend(
        &self,
        ctx: &hms_access::RequestContext,
        deadline: DateTime<Utc>,
        patient: Uuid,
        id: Uuid,
        query: ChartTrendQuery,
    ) -> Result<ListResponse<ChartTrendPoint>, ApiError> {
        require_patient_read(ctx, self.facility_id())?;
        let page = note_page_request(query.cursor.as_deref(), query.limit)?;
        let limit = page.fetch_limit();
        let rows = charts::trend(
            self.pool(),
            actor(ctx, deadline),
            patient,
            id,
            query,
            page.cursor,
            limit,
        )
        .await
        .map_err(map_error)?;
        Ok(page_response(rows, page.limit, |row| {
            encode_cursor(row.measured_at, row.id)
        }))
    }
}
