use super::*;
use hms_db::laboratory_catalog::configuration::{self as repository, ConfigurationKind};
use hms_domain::laboratory_catalog_configuration::*;

impl LaboratoryCatalogAdministrationService {
    pub async fn configuration_current(
        &self,
        ctx: &RequestContext,
        id: Uuid,
        kind: ConfigurationKind,
    ) -> Result<LaboratoryCatalogConfigurationState, ApiError> {
        let actor = self.read_actor(ctx)?;
        repository::current(self.state.db_pool(), actor, id, kind)
            .await
            .map_err(|error| publication_error(error, false))
    }

    pub async fn configuration_command(
        &self,
        ctx: &RequestContext,
        deadline: DateTime<Utc>,
        input: LaboratoryCatalogConfigurationInput,
    ) -> Result<ObjectResponse<LaboratoryCatalogConfigurationCommandReceipt>, ApiError> {
        let actor = self.write_actor(ctx, deadline)?;
        Ok(object(
            repository::command(self.state.db_pool(), actor, input)
                .await
                .map_err(|error| publication_error(error, true))?,
        ))
    }

    pub async fn configuration_receipt(
        &self,
        ctx: &RequestContext,
        deadline: DateTime<Utc>,
        key: Uuid,
    ) -> Result<ObjectResponse<LaboratoryCatalogConfigurationCommandReceipt>, ApiError> {
        let actor = self.write_actor(ctx, deadline)?;
        Ok(object(
            repository::receipt(self.state.db_pool(), actor, key)
                .await
                .map_err(|error| publication_error(error, false))?
                .ok_or_else(not_found)?,
        ))
    }
}

fn publication_error(error: anyhow::Error, write: bool) -> ApiError {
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
            "laboratory_catalog_configuration_write_unconfirmed"
        } else {
            "laboratory_catalog_configuration_read_failed"
        },
        message: if write {
            "Keep the reviewed request and recover its original result."
        } else {
            "The catalogue configuration could not be loaded."
        },
        details: serde_json::json!({}),
    }
}
