import { InventoryDirectorySearch, InventoryDirectoryPagination } from '../../components/InventoryDirectoryControls';

export function DirectoryFilters(props) {
  return <InventoryDirectorySearch {...props} section="catalog" label="Find an item by name or code" all="All items" />;
}

export function CatalogPagination(props) {
  return <InventoryDirectoryPagination label="Catalog pages" {...props} />;
}
