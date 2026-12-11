//! Explicit definition workflows reuse the dedicated no-patient management actor.
use super::*;
use hms_db::laboratory_catalog::test_definitions as definitions;
use hms_domain::laboratory_test_definitions::*;

impl LaboratoryCatalogAdministrationService {
    pub async fn definition_command(
        &self,
        ctx: &RequestContext,
        deadline: DateTime<Utc>,
        input: LaboratoryTestDefinitionReviewedInput,
    ) -> Result<ObjectResponse<LaboratoryTestDefinitionCommandReceipt>, ApiError> {
        let actor = self.write_actor(ctx, deadline)?;
        Ok(object(
            definitions::command(self.state.db_pool(), actor, input)
                .await
                .map_err(|e| error(e, true))?,
        ))
    }
    pub async fn current_definition(
        &self,
        ctx: &RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<LaboratoryTestDefinition>, ApiError> {
        let actor = self.read_actor(ctx)?;
        require_id(id)?;
        Ok(object(
            definitions::current(self.state.db_pool(), actor, id)
                .await
                .map_err(|e| error(e, false))?,
        ))
    }
    pub async fn definition_receipt(
        &self,
        ctx: &RequestContext,
        deadline: DateTime<Utc>,
        key: Uuid,
    ) -> Result<ObjectResponse<LaboratoryTestDefinitionCommandReceipt>, ApiError> {
        let actor = self.write_actor(ctx, deadline)?;
        require_id(key)?;
        Ok(object(
            definitions::receipt(self.state.db_pool(), actor, key)
                .await
                .map_err(|e| error(e, false))?
                .ok_or_else(not_found)?,
        ))
    }
    pub async fn definition_revision(
        &self,
        ctx: &RequestContext,
        id: Uuid,
        revision: Uuid,
    ) -> Result<ObjectResponse<LaboratoryTestDefinitionRevision>, ApiError> {
        let actor = self.read_actor(ctx)?;
        require_id(id)?;
        require_id(revision)?;
        Ok(object(
            definitions::revision(self.state.db_pool(), actor, id, revision)
                .await
                .map_err(|e| error(e, false))?
                .ok_or_else(not_found)?,
        ))
    }
    pub async fn definition_history(
        &self,
        ctx: &RequestContext,
        id: Uuid,
        input: LaboratoryCatalogHistoryQuery,
    ) -> Result<ListResponse<LaboratoryTestDefinitionHistoryItem>, ApiError> {
        let actor = self.read_actor(ctx)?;
        require_id(id)?;
        let (cursor, limit) = page_request(input.cursor, input.limit)?;
        let rows = definitions::history(
            self.state.db_pool(),
            actor,
            id,
            cursor,
            i64::from(limit) + 1,
        )
        .await
        .map_err(|e| error(e, false))?;
        Ok(common::page_response(rows, limit, |r| {
            common::encode_cursor(r.recorded_at, r.id)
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
    // A lost commit acknowledgment must remain uncertain, not a definite conflict.
    ApiError {
        status: axum::http::StatusCode::INTERNAL_SERVER_ERROR,
        code: if write {
            "laboratory_definition_write_unconfirmed"
        } else {
            "laboratory_definition_read_failed"
        },
        message: if write {
            "Keep this reviewed request and recover its original result."
        } else {
            "The definition evidence could not be loaded."
        },
        details: serde_json::json!({}),
    }
}
