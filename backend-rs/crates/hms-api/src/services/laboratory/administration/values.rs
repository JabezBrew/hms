use super::*;
use hms_db::laboratory_catalog::values as repository;
use hms_domain::laboratory_catalog_values::*;

impl LaboratoryCatalogAdministrationService {
    pub async fn catalog_values(
        &self,
        ctx: &RequestContext,
        kind: LabCatalogKind,
        id: Uuid,
    ) -> Result<ObjectResponse<LaboratoryCatalogValuesState>, ApiError> {
        let actor = self.read_actor(ctx)?;
        Ok(object(
            repository::current(self.state.db_pool(), actor, kind, id)
                .await
                .map_err(|error| map_error(error, false))?,
        ))
    }

    pub async fn correct_catalog_values(
        &self,
        ctx: &RequestContext,
        deadline: DateTime<Utc>,
        kind: LabCatalogKind,
        id: Uuid,
        input: CorrectLaboratoryCatalogValuesRequest,
    ) -> Result<ObjectResponse<LaboratoryCatalogValuesReceipt>, ApiError> {
        let actor = self.write_actor(ctx, deadline)?;
        Ok(object(
            repository::command(self.state.db_pool(), actor, kind, id, input)
                .await
                .map_err(|error| map_error(error, true))?,
        ))
    }

    pub async fn catalog_values_receipt(
        &self,
        ctx: &RequestContext,
        deadline: DateTime<Utc>,
        key: Uuid,
    ) -> Result<ObjectResponse<LaboratoryCatalogValuesReceipt>, ApiError> {
        let actor = self.write_actor(ctx, deadline)?;
        Ok(object(
            repository::receipt(self.state.db_pool(), actor, key)
                .await
                .map_err(|error| map_error(error, false))?
                .ok_or_else(not_found)?,
        ))
    }
}

fn map_error(error: anyhow::Error, write: bool) -> ApiError {
    if let Some(denial) = ApiError::network_publication(&error) {
        return denial;
    }
    if error.is::<LabCatalogError>()
        || error.is::<hms_db::clinical::prescription_courses::PrescriptionCourseError>()
        || error.is::<hms_db::clinical::medication_access::MedicationAccessError>()
    {
        return repository_error(error, write);
    }
    if let Some(kind) = error
        .downcast_ref::<sqlx::Error>()
        .and_then(db::database_error)
    {
        return repository_error(kind.into(), write);
    }
    ApiError {
        status: axum::http::StatusCode::INTERNAL_SERVER_ERROR,
        code: if write {
            "laboratory_catalog_values_write_unconfirmed"
        } else {
            "laboratory_catalog_values_read_failed"
        },
        message: if write {
            "Keep this reviewed request and recover its original result."
        } else {
            "The catalogue values could not be loaded."
        },
        details: serde_json::json!({}),
    }
}
