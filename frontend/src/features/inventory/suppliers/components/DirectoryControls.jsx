import { InventoryDirectorySearch, InventoryDirectoryPagination } from '../../components/InventoryDirectoryControls';

export function DirectoryFilters(props) {
  return <InventoryDirectorySearch {...props} section="suppliers" label="Find a supplier by name or code" all="All suppliers" />;
}

export function SupplierPagination(props) {
  return <InventoryDirectoryPagination label="Supplier pages" {...props} />;
}
