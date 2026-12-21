import { InventoryDirectorySearch, InventoryDirectoryPagination } from '../../components/InventoryDirectoryControls';

export function DirectoryFilters(props) {
  return <InventoryDirectorySearch {...props} section="categories" label="Find a category by name or code" all="All categories" />;
}

export function CategoryPagination(props) {
  return <InventoryDirectoryPagination label="Category pages" {...props} />;
}
