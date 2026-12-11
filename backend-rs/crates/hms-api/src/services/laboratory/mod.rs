mod administration;
mod catalog;
mod common;
mod orders;
mod results;
mod specimens;

pub use administration::LaboratoryCatalogAdministrationService;
pub use catalog::LabCatalogService;
pub use orders::LabOrdersService;
pub use results::LabResultsService;
pub use specimens::LabSpecimensService;

use crate::state::AppState;

/// Uses the same admission and paging contract as the normal list service.
#[cfg(feature = "lab-orders-trial")]
pub fn prepare_trial_order_page(
    context: &hms_access::RequestContext,
    facility_id: uuid::Uuid,
    cursor: Option<String>,
    limit: Option<u8>,
) -> Result<(Option<hms_db::laboratory::LabCursor>, u8), crate::error::ApiError> {
    common::require_laboratory_list_access(context, facility_id)?;
    common::page_request(cursor, limit)
}

#[derive(Clone)]
pub struct LaboratoryServices {
    state: AppState,
}

impl LaboratoryServices {
    pub fn new(state: AppState) -> Self {
        Self { state }
    }

    pub fn catalog(&self) -> LabCatalogService {
        LabCatalogService::new(self.state.clone())
    }

    pub fn administration(&self) -> LaboratoryCatalogAdministrationService {
        LaboratoryCatalogAdministrationService::new(self.state.clone())
    }

    pub fn orders(&self) -> LabOrdersService {
        LabOrdersService::new(self.state.clone())
    }

    pub fn specimens(&self) -> LabSpecimensService {
        LabSpecimensService::new(self.state.clone())
    }

    pub fn results(&self) -> LabResultsService {
        LabResultsService::new(self.state.clone())
    }
}

impl AppState {
    pub fn laboratory_services(&self) -> LaboratoryServices {
        LaboratoryServices::new(self.clone())
    }
}
