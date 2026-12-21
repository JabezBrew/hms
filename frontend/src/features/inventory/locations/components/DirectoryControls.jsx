import { InventoryDirectorySearch, InventoryDirectoryPagination, InventoryFilter } from '../../components/InventoryDirectoryControls';
import { LOCATION_TYPES, TEMPERATURE_ZONES } from '../model';

export function DirectoryFilters({ state, onChange, disabled }) {
  return (
    <InventoryDirectorySearch section="locations" searchId="location-search" label="Find a location by name or code" {...{ state, onChange, disabled }}>
      <div className="grid min-w-0 gap-3 @xs/directory:grid-cols-2 @lg/directory:grid-cols-3">
        <InventoryFilter id="location-filter-type" label="Types" all="All types" value={state.location_type}
          options={LOCATION_TYPES} onChange={location_type => onChange({ ...state, location_type })} disabled={disabled} />
        <InventoryFilter id="location-filter-zone" label="Temperature zones" all="All temperature zones"
          value={state.temperature_zone} options={TEMPERATURE_ZONES}
          onChange={temperature_zone => onChange({ ...state, temperature_zone })} disabled={disabled} />
        <InventoryFilter id="location-filter-status" label="Statuses" all="All statuses" value={state.status}
          options={{ active: 'Active', inactive: 'Inactive' }} onChange={status => onChange({ ...state, status })} disabled={disabled} />
      </div>
    </InventoryDirectorySearch>
  );
}

export function DirectoryPagination(props) {
  return <InventoryDirectoryPagination label="Storage location pages" pageSizeLabel="Up to 25 locations" {...props} />;
}
