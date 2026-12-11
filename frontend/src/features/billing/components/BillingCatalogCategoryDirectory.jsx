import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useDebounce } from '@/hooks/use-debounce';
import { useBillingCategories } from '../hooks/useBillingCatalogMetadata';
import { ServiceCategoryTable } from './ServiceCatalogTables';

export function BillingCatalogCategoryDirectory({ access, onEdit }) {
  const [search, setSearch] = useState('');
  const [pages, setPages] = useState([null]);
  const debounced = useDebounce(search, 250);
  const query = useBillingCategories(access, { cursor: pages.at(-1), search: debounced.trim() });
  const result = query.isFetchedAfterMount && !query.isError ? query.data : null;
  const next = result?.page?.has_next ? result.page.next_cursor : null;
  const rows = result?.data.map((category) => ({ ...category, is_active: category.active }));
  return (
    <section className="space-y-3" aria-label="Billing service categories">
      <Input value={search} aria-label="Search categories" placeholder="Search categories"
        onChange={(event) => { setSearch(event.target.value); setPages([null]); }} />
      {!access.canRead || query.isError ? <p role="alert">Categories are unavailable.</p> : !result
        ? <p role="status">Loading categories…</p> : rows.length
          ? <ServiceCategoryTable rows={rows} onEdit={onEdit} /> : <p role="status">No categories found.</p>}
      {access.canRead && (pages.length > 1 || next) ? (
        <nav aria-label="Category pages" className="flex gap-2">
          <Button type="button" variant="outline" size="sm" disabled={pages.length < 2 || query.isFetching}
            onClick={() => setPages((current) => current.slice(0, -1))}>Previous</Button>
          <Button type="button" variant="outline" size="sm" disabled={!next || pages.includes(next) || query.isFetching}
            onClick={() => setPages((current) => [...current, next])}>Next</Button>
        </nav>
      ) : null}
    </section>
  );
}
