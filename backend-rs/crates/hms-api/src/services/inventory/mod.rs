pub(crate) mod analytics;
mod catalog;
mod categories;
pub use categories::InventoryCategoryService;
mod suppliers;
pub use suppliers::InventorySupplierService;
mod items;
pub use items::InventoryItemService;
mod storage_locations;
pub use storage_locations::StorageLocationService;
mod common;
mod controlled_substances;
mod pharmacy;
mod procurement;
pub(crate) mod procurement_lifecycle;
mod standing_orders;
mod stock_control;
mod transfers;
pub use standing_orders::StandingOrderTemplateService;

pub use catalog::InventoryCatalogService;
pub use controlled_substances::ControlledSubstancesService;
pub use pharmacy::PharmacyService;
pub use procurement::ProcurementService;
pub use stock_control::StockControlService;
pub(crate) use transfers::StockTransferService;

use crate::state::AppState;

#[derive(Clone)]
pub struct InventoryServices {
    state: AppState,
}

impl InventoryServices {
    pub fn new(state: AppState) -> Self {
        Self { state }
    }

    pub fn controlled_substances(&self) -> ControlledSubstancesService {
        ControlledSubstancesService::new(self.state.clone())
    }

    pub fn storage_locations(&self) -> StorageLocationService {
        StorageLocationService::new(self.state.clone())
    }

    pub fn categories(&self) -> InventoryCategoryService {
        InventoryCategoryService::new(self.state.clone())
    }

    pub fn suppliers(&self) -> InventorySupplierService {
        InventorySupplierService::new(self.state.clone())
    }

    pub fn items(&self) -> InventoryItemService {
        InventoryItemService::new(self.state.clone())
    }

    pub fn catalog(&self) -> InventoryCatalogService {
        InventoryCatalogService::new(self.state.clone())
    }

    pub fn pharmacy(&self) -> PharmacyService {
        PharmacyService::new(self.state.clone())
    }

    pub fn procurement(&self) -> ProcurementService {
        ProcurementService::new(self.state.clone())
    }

    pub fn stock_control(&self) -> StockControlService {
        StockControlService::new(self.state.clone())
    }

    pub(crate) fn transfers(&self) -> StockTransferService {
        StockTransferService::new(self.state.clone())
    }
    pub fn standing_orders(&self) -> StandingOrderTemplateService {
        StandingOrderTemplateService::new(self.state.clone())
    }
}

impl AppState {
    pub fn inventory_services(&self) -> InventoryServices {
        InventoryServices::new(self.clone())
    }
}
