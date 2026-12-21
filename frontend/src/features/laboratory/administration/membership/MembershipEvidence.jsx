import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { PageState } from '@/shared/components/page/PageState';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { CatalogPagination } from '../components/CatalogDirectory';
import { useCatalogRead } from '../useCatalogRead';
import { membershipApi } from './api';
import { membershipKeys } from './keys';

const PAGE_SIZE = 25;

export function MembershipTable({ label, rows, onRemove = null, changes = false, disabled = false }) {
  const [page, setPage] = useState(0);
  const lastPage = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const visiblePage = Math.min(page, lastPage);
  if (!rows.length) return <p className="text-sm text-muted-foreground">No tests in this panel.</p>;
  return <div className="grid min-w-0 gap-3">
    <Table stickyColumn={1} aria-label={label} selectionMode="none">
      <TableHeader>
        <TableColumn id="test" isRowHeader>Test</TableColumn>
        <TableColumn id="specimen">Specimen and unit</TableColumn>
        <TableColumn id="availability">Availability</TableColumn>
        {changes && <TableColumn id="change">Change</TableColumn>}
        {onRemove && <TableColumn id="action"><span className="sr-only">Actions</span></TableColumn>}
      </TableHeader>
      <TableBody items={rows.slice(visiblePage * PAGE_SIZE, (visiblePage + 1) * PAGE_SIZE)}>{row => <TableRow id={row.id} textValue={row.name || row.code}>
        <TableCell className="min-w-36 max-w-72 whitespace-normal [overflow-wrap:anywhere]">
          <p>{row.name}</p><p className="font-mono text-xs text-muted-foreground">{row.code} · Revision {row.version}</p>
          {row.category && <p className="text-xs text-muted-foreground">{row.category}</p>}
        </TableCell>
        <TableCell className="max-w-44 whitespace-normal [overflow-wrap:anywhere]">{row.specimen_type || '—'} · {row.result_unit === null ? '—' : row.result_unit}</TableCell>
        <TableCell><Badge variant="secondary">{row.is_active ? 'Active' : 'Inactive'}</Badge></TableCell>
        {changes && <TableCell>{row.change}</TableCell>}
        {onRemove && <TableCell><Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => onRemove(row.id)} aria-label={`Remove ${row.name}`}>Remove</Button></TableCell>}
      </TableRow>}</TableBody>
    </Table>
    {lastPage > 0 && <CatalogPagination label={`${label} pages`} page={visiblePage} hasNext={visiblePage < lastPage} busy={false}
      onPrevious={() => setPage(visiblePage - 1)} onNext={() => setPage(visiblePage + 1)} />}
  </div>;
}

export function MembershipManifest({ value, label = 'Reviewed tests' }) {
  const added = new Set(value.added_test_ids), removed = new Set(value.removed_test_ids);
  const rows = value.members.map(({ facts }) => ({ ...facts,
    change: added.has(facts.id) ? 'Added' : removed.has(facts.id) ? 'Removed' : 'Retained' }));
  return <div className="grid min-w-0 gap-3">
    <p className="text-sm">{value.baseline_test_ids.length} current · {value.desired_test_ids.length} proposed · {added.size} added · {removed.size} removed</p>
    <MembershipTable label={label} rows={rows} changes />
  </div>;
}

export function MembershipResult({ receipt }) {
  const saved = receipt.revision;
  return <div className="grid min-w-0 gap-3">
    <p className="font-medium">{saved.changed ? 'Membership saved' : 'Membership unchanged'}</p>
    <p className="text-sm">{saved.resulting_panel.name} · Revision {saved.resulting_panel.version}</p>
    <dl className="grid min-w-0 gap-2 text-sm">
      <div><dt className="font-medium">Recorded</dt><dd><time dateTime={saved.recorded_at}>{new Date(saved.recorded_at).toLocaleString()}</time></dd></div>
      <div><dt className="font-medium">Reason</dt><dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{receipt.reviewed_input.reason}</dd></div>
    </dl>
    <MembershipManifest value={saved.reviewed} label="Recorded membership review" />
  </div>;
}

export function MembershipHistory({ panelId, access, onDenied }) {
  const [cursors, setCursors] = useState([undefined]), [selected, setSelected] = useState(null);
  const page = cursors.length - 1, cursor = cursors[page];
  const key = membershipKeys.detail(access.scope, panelId);
  const history = useCatalogRead({ access, queryKey: [...key, 'history', hashQueryValue(cursor || '')], read: signal => membershipApi.history(panelId, { cursor, signal }), onDenied });
  const revision = useCatalogRead({ access, queryKey: [...key, 'revision', hashQueryValue(selected || '')], enabled: selected !== null,
    read: signal => membershipApi.revision(panelId, selected, { signal }), onDenied });
  return <section className="grid min-w-0 gap-3" aria-label="Membership history">
    {history.isFetching ? <PageState variant="loading" title="Loading membership history" fullHeight={false} /> : !history.current
      ? <PageState variant="error" title="Membership history unavailable" fullHeight={false} action={() => history.refetch()} />
      : <>
        {history.value.data.length ? <ul className="grid gap-2">{history.value.data.map(row => <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
          <span className="text-sm"><time dateTime={row.recorded_at}>{new Date(row.recorded_at).toLocaleString()}</time> · Revision {row.before_version} → {row.after_version} · {row.added_count} added, {row.removed_count} removed</span>
          <Button type="button" variant="outline" aria-pressed={selected === row.id} onClick={() => setSelected(row.id)}>View revision</Button>
        </li>)}</ul> : <p className="text-sm text-muted-foreground">No membership changes recorded.</p>}
        <CatalogPagination label="Membership history pages" page={page} hasNext={history.value.page.has_next} busy={false}
          onPrevious={() => { setSelected(null); setCursors(cursors.slice(0, -1)); }}
          onNext={() => { setSelected(null); setCursors([...cursors, history.value.page.next_cursor]); }} />
      </>}
    {selected && (revision.current && !revision.isFetching ? <MembershipManifest value={revision.value.reviewed} label="Historical membership review" />
      : <PageState variant={revision.isFetching ? 'loading' : 'error'} title={revision.isFetching ? 'Loading membership revision' : 'Membership revision unavailable'} fullHeight={false} />)}
  </section>;
}
