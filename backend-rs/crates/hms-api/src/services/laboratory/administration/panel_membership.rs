//! Reviewed panel recipe changes share the ordinary catalogue authority.
use super::*;
use hms_db::laboratory_catalog::panel_membership as repository;
use hms_domain::laboratory_panel_membership::*;

impl LaboratoryCatalogAdministrationService {
    pub async fn panel_membership_preview(
        &self,
        ctx: &RequestContext,
        panel: Uuid,
        input: LaboratoryPanelMembershipPreviewRequest,
    ) -> Result<ObjectResponse<LaboratoryPanelMembershipPreview>, ApiError> {
        let actor = self.read_actor(ctx)?;
        require_id(panel)?;
        Ok(object(
            repository::preview(self.state.db_pool(), actor, panel, input)
                .await
                .map_err(|e| error(e, false))?,
        ))
    }

    pub async fn correct_panel_membership(
        &self,
        ctx: &RequestContext,
        deadline: DateTime<Utc>,
        panel: Uuid,
        input: CorrectLaboratoryPanelMembershipRequest,
    ) -> Result<ObjectResponse<LaboratoryPanelMembershipCommandReceipt>, ApiError> {
        let actor = self.write_actor(ctx, deadline)?;
        require_id(panel)?;
        Ok(object(
            repository::command(self.state.db_pool(), actor, panel, input)
                .await
                .map_err(|e| error(e, true))?,
        ))
    }

    pub async fn panel_membership_receipt(
        &self,
        ctx: &RequestContext,
        deadline: DateTime<Utc>,
        key: Uuid,
    ) -> Result<ObjectResponse<LaboratoryPanelMembershipCommandReceipt>, ApiError> {
        let actor = self.write_actor(ctx, deadline)?;
        require_id(key)?;
        Ok(object(
            repository::receipt(self.state.db_pool(), actor, key)
                .await
                .map_err(|e| error(e, false))?
                .ok_or_else(not_found)?,
        ))
    }

    pub async fn panel_membership_revision(
        &self,
        ctx: &RequestContext,
        panel: Uuid,
        revision: Uuid,
    ) -> Result<ObjectResponse<LaboratoryPanelMembershipRevision>, ApiError> {
        let actor = self.read_actor(ctx)?;
        require_id(panel)?;
        require_id(revision)?;
        Ok(object(
            repository::revision(self.state.db_pool(), actor, panel, revision)
                .await
                .map_err(|e| error(e, false))?
                .ok_or_else(not_found)?,
        ))
    }

    pub async fn panel_membership_history(
        &self,
        ctx: &RequestContext,
        panel: Uuid,
        input: LaboratoryCatalogHistoryQuery,
    ) -> Result<ListResponse<LaboratoryPanelMembershipHistoryItem>, ApiError> {
        let actor = self.read_actor(ctx)?;
        require_id(panel)?;
        let (cursor, limit) = page_request(input.cursor, input.limit)?;
        let history = repository::history(
            self.state.db_pool(),
            actor,
            panel,
            cursor,
            i64::from(limit) + 1,
        )
        .await
        .map_err(|e| error(e, false))?;
        Ok(common::page_response(history, limit, |row| {
            common::encode_cursor(row.recorded_at, row.id)
        }))
    }
}

fn error(error: anyhow::Error, write: bool) -> ApiError {
    if let Some(denial) = ApiError::network_publication(&error) {
        return denial;
    }
    if error.is::<LabCatalogError>()
        || error.is::<hms_db::clinical::prescription_courses::PrescriptionCourseError>()
        || error.is::<hms_db::clinical::medication_access::MedicationAccessError>()
    {
        return repository_error(error, write);
    }
    if let Some(database) = error.downcast_ref::<sqlx::Error>() {
        if let Some(kind) = db::database_error(database) {
            return repository_error(kind.into(), write);
        }
    }
    ApiError {
        status: axum::http::StatusCode::INTERNAL_SERVER_ERROR,
        code: if write {
            "laboratory_panel_membership_write_unconfirmed"
        } else {
            "laboratory_panel_membership_read_failed"
        },
        message: if write {
            "Keep this reviewed request and recover its original result."
        } else {
            "The panel membership evidence could not be loaded."
        },
        details: serde_json::json!({}),
    }
}
