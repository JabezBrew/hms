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
    <section aria-label="Insurance catalog" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg">Insurance catalog</h2>
        <div className="mr-auto flex gap-1" role="group" aria-label="Insurance catalog sections">
          <Button type="button" size="sm" variant={kind === 'provider' ? 'default' : 'outline'} aria-pressed={kind === 'provider'} onClick={() => changeKind('provider')}>Providers</Button>
          <Button type="button" size="sm" variant={kind === 'plan' ? 'default' : 'outline'} aria-pressed={kind === 'plan'} onClick={() => changeKind('plan')}>Plans</Button>
        </div>
        {access.canWrite && <Button type="button" size="sm" variant="outline" onClick={(event) => onOpen(kind, null, event.currentTarget)}>{kind === 'provider' ? 'Add provider' : 'Add plan'}</Button>}
      </div>
      {query.isError ? <p role="alert">Catalog records could not be loaded.</p> : !current ? <p role="status">Loading insurance catalog…</p> : (
        <Table stickyColumn={1} aria-label={title} size="sm" selectionMode="none">
          <TableHeader>
            <TableColumn id="name" isRowHeader>Name</TableColumn>
            <TableColumn id="code">Code</TableColumn>
            {kind === 'plan' && <TableColumn id="coverage">Coverage</TableColumn>}
            <TableColumn id="status">Status</TableColumn>
            {access.canWrite && <TableColumn id="actions"><span className="sr-only">Actions</span></TableColumn>}
          </TableHeader>
          <TableBody items={current.data} renderEmptyState={() => 'No insurance records.'} dependencies={[kind, access.canWrite]}>
            {(row) => <TableRow id={row.id} textValue={row.name}>
              <TableCell className="[overflow-wrap:anywhere]">
                {row.name}
                {kind === 'plan' && row.provider_name && <p className="text-xs text-muted-foreground">{row.provider_name}</p>}
              </TableCell>
              <TableCell className="font-mono [overflow-wrap:anywhere]">{row.code}</TableCell>
              {kind === 'plan' && <TableCell className="tabular-nums">{row.coverage_percentage != null ? `${row.coverage_percentage}%` : '—'}</TableCell>}
              <TableCell>{row.is_active ? 'Active' : 'Inactive'}</TableCell>
              {access.canWrite && <TableCell className="text-right!"><Button type="button" variant="outline" size="sm" onClick={(event) => onOpen(kind, row, event.currentTarget)}>Review record</Button></TableCell>}
            </TableRow>}
          </TableBody>
        </Table>
      )}
      {(cursors.length > 1 || current?.page?.next_cursor) && <div className="flex flex-wrap gap-2">
        {cursors.length > 1 && <Button type="button" size="sm" variant="outline" onClick={() => setCursors((values) => values.slice(0, -1))}>Previous catalog page</Button>}
        {current?.page?.next_cursor && <Button type="button" size="sm" variant="outline" onClick={() => setCursors((values) => [...values, current.page.next_cursor])}>Next catalog page</Button>}
      </div>}
    </section>
  );
}
