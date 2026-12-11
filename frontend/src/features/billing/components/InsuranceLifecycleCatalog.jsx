import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { useInsuranceDirectory } from '../hooks/useInsuranceLifecycleAccess';

export function InsuranceLifecycleCatalog({ access, onOpen, refresh }) {
  const [kind, setKind] = useState('provider');
  const [cursors, setCursors] = useState([null]);
  const query = useInsuranceDirectory(access, kind, { cursor: cursors.at(-1) });
  const refetch = query.refetch;
  useEffect(() => { if (refresh > 0) void refetch(); }, [refresh, refetch]);
  const current = query.isFetchedAfterMount && !query.isFetching && !query.isError ? query.data : null;
  const title = kind === 'provider' ? 'Providers' : 'Plans';
  const changeKind = (next) => { setKind(next); setCursors([null]); };

  return (
    <section aria-label="Insurance catalog" className="space-y-3 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg">Insurance catalog</h2>
        {access.canWrite && <Button type="button" variant="outline" onClick={(event) => onOpen(kind, null, event.currentTarget)}>{kind === 'provider' ? 'Add provider' : 'Add plan'}</Button>}
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Insurance catalog sections">
        <Button type="button" size="sm" variant="outline" aria-pressed={kind === 'provider'} onClick={() => changeKind('provider')}>Providers</Button>
        <Button type="button" size="sm" variant="outline" aria-pressed={kind === 'plan'} onClick={() => changeKind('plan')}>Plans</Button>
      </div>
      {query.isError ? <p role="alert">Catalog records could not be loaded.</p> : !current ? <p role="status">Loading insurance catalog…</p> : (
        <Table aria-label={title} size="sm" selectionMode="none">
          <TableHeader>
            <TableColumn id="name" isRowHeader>Name</TableColumn><TableColumn id="code">Code</TableColumn>
            <TableColumn id="status">Status</TableColumn><TableColumn id="actions"><span className="sr-only">Actions</span></TableColumn>
          </TableHeader>
          <TableBody items={current.data} renderEmptyState={() => 'No insurance records.'} dependencies={[kind, access.canWrite]}>
            {(row) => <TableRow id={row.id} textValue={row.name}>
              <TableCell>{row.name}</TableCell><TableCell>{row.code}</TableCell><TableCell>{row.is_active ? 'Active' : 'Inactive'}</TableCell>
              <TableCell>{access.canWrite && <Button type="button" variant="outline" size="sm" onClick={(event) => onOpen(kind, row, event.currentTarget)}>Review record</Button>}</TableCell>
            </TableRow>}
          </TableBody>
        </Table>
      )}
      <div className="flex flex-wrap gap-2">
        {cursors.length > 1 && <Button type="button" size="sm" variant="outline" onClick={() => setCursors((values) => values.slice(0, -1))}>Previous catalog page</Button>}
        {current?.page?.next_cursor && <Button type="button" size="sm" variant="outline" onClick={() => setCursors((values) => [...values, current.page.next_cursor])}>Next catalog page</Button>}
      </div>
    </section>
  );
}
