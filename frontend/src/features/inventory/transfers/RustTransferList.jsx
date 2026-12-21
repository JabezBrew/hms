import { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { validId, validTimestamp } from '../catalog/model';
import { transferActionLabels, transferActions, transferStatusLabel } from './commandModel';

const timeFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

function Reference({ value }) {
  return <span className="break-all font-mono text-xs">{validId(value) ? value : 'Request reference unavailable'}</span>;
}

function Item({ row }) {
  return <div className="grid min-w-0 gap-1">
    <p className="break-words font-medium">{typeof row.item_name === 'string' && row.item_name.trim() ? row.item_name : 'Item name unavailable'}</p>
    <p className="text-sm text-muted-foreground">Quantity requested: {Number.isSafeInteger(row.quantity) && row.quantity > 0 ? row.quantity : 'Exact quantity unavailable'}</p>
  </div>;
}

function RecordedUnit({ value }) {
  if (value === null) return <span className="text-sm text-muted-foreground">Unit not recorded</span>;
  if (typeof value !== 'string') return <span className="text-sm text-muted-foreground">Recorded unit unavailable</span>;
  return <code className="block max-h-24 min-w-0 overflow-y-auto whitespace-pre-wrap break-all font-mono text-xs">{JSON.stringify(value)}</code>;
}

function Location({ id, label, locations }) {
  const name = locations.get(id);
  return <div className="grid min-w-0 gap-1">
    <p className="text-xs text-muted-foreground">{label}</p>
    <Reference value={id} />
    <p className="break-words text-xs text-muted-foreground">{name ? <>Current label: {name}</> : 'Current label unavailable'}</p>
  </div>;
}

function Route({ row, locations }) {
  return <div className="grid min-w-0 gap-3">
    <Location id={row.from_location_id} label="Source" locations={locations} />
    <Location id={row.to_location_id} label="Destination" locations={locations} />
  </div>;
}

function Status({ value }) {
  return <Badge variant="secondary">{transferStatusLabel(value)}</Badge>;
}

function RecordedTime({ value }) {
  if (!validTimestamp(value)) return <span>Recorded time unavailable</span>;
  const date = new Date(value);
  return <time dateTime={value} className="break-words text-xs">{Number.isFinite(date.getTime()) ? `${timeFormat.format(date)} UTC` : value}</time>;
}

const exceptionActionLabels = { isolate: 'Record isolation', review_exception: 'Review isolation' };

function RowActions({ row, onReview, disabled, exceptionSupported }) {
  const actions = transferActions(row);
  if (exceptionSupported && typeof row.requested_unit === 'string' && validId(row.id)) {
    if (row.status === 'in_transit') actions.push('isolate');
    if (row.status === 'exception_closed') actions.push('review_exception');
  }
  const label = action => transferActionLabels[action] || exceptionActionLabels[action];
  return actions.length > 0 && <div className="flex flex-wrap gap-2">
    {actions.map(action => <Button key={action} type="button" size="sm" variant="outline" disabled={disabled}
      aria-label={`${label(action)} ${row.item_name}`} onClick={() => onReview(row, action)}>{label(action)}</Button>)}
  </div>;
}

function DesktopList({ rows, locations, ...actions }) {
  return <div className="hidden min-w-0 max-w-full md:block">
    <Table aria-label="Transfer requests" selectionMode="none" stickyColumn={2}>
      <TableHeader>
        <TableColumn id="reference" isRowHeader>Request reference</TableColumn>
        <TableColumn id="item">Item and quantity</TableColumn>
        <TableColumn id="unit">Recorded stock unit</TableColumn>
        <TableColumn id="locations">Locations</TableColumn>
        <TableColumn id="status">Status</TableColumn>
        <TableColumn id="requested">Requested at</TableColumn>
        {actions.onReview && <TableColumn id="actions">Actions</TableColumn>}
      </TableHeader>
      <TableBody>{rows.map(row => <TableRow key={row.id} id={row.id}>
        <TableCell className="min-w-40 max-w-56 whitespace-normal align-top"><Reference value={row.id} /></TableCell>
        <TableCell className="min-w-40 max-w-64 whitespace-normal align-top"><Item row={row} /></TableCell>
        <TableCell className="min-w-28 max-w-56 whitespace-normal align-top"><RecordedUnit value={row.requested_unit} /></TableCell>
        <TableCell className="min-w-56 max-w-72 whitespace-normal align-top"><Route row={row} locations={locations} /></TableCell>
        <TableCell className="align-top"><Status value={row.status} /></TableCell>
        <TableCell className="min-w-32 whitespace-normal align-top"><RecordedTime value={row.created_at} /></TableCell>
        {actions.onReview && <TableCell className="min-w-32 align-top"><RowActions row={row} {...actions} /></TableCell>}
      </TableRow>)}</TableBody>
    </Table>
  </div>;
}

function MobileList({ rows, locations, ...actions }) {
  return <ul aria-label="Transfer request cards" className="grid min-w-0 gap-4 md:hidden">
    {rows.map(row => <li key={row.id} className="grid min-w-0 gap-4 rounded-xl border bg-card p-4">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3"><div className="min-w-0 flex-1"><Item row={row} /></div><Status value={row.status} /></div>
      <dl className="grid min-w-0 gap-4 text-sm">
        <div><dt className="text-xs text-muted-foreground">Request reference</dt><dd><Reference value={row.id} /></dd></div>
        <div><dt className="text-xs text-muted-foreground">Recorded stock unit</dt><dd><RecordedUnit value={row.requested_unit} /></dd></div>
        <div><dt className="text-xs text-muted-foreground">Locations</dt><dd><Route row={row} locations={locations} /></dd></div>
        <div><dt className="text-xs text-muted-foreground">Requested at</dt><dd><RecordedTime value={row.created_at} /></dd></div>
      </dl>
      {actions.onReview && <RowActions row={row} {...actions} />}
    </li>)}
  </ul>;
}

export function RustTransferList({ transfers, locations = [], ...actions }) {
  const labels = new Map(locations.filter(row => validId(row?.id) && typeof row.name === 'string' && row.name.trim()).map(row => [row.id, row.name]));
  return <div className="grid min-w-0 gap-3">
    <DesktopList rows={transfers} locations={labels} {...actions} />
    <MobileList rows={transfers} locations={labels} {...actions} />
  </div>;
}

export function RustTransferPagination({ data, page, onPageChange, busy }) {
  const current = Number(data?.page || page || 1);
  const count = Array.isArray(data?.results) ? data.results.length : 0;
  useEffect(() => {
    if (data?.cursor_missing && Number(data?.requested_page || page || 1) !== current) onPageChange(current);
  }, [current, data?.cursor_missing, data?.requested_page, page, onPageChange]);
  return <nav aria-label="Transfer request pages" className="flex min-w-0 flex-wrap items-center justify-between gap-3">
    <p className="text-sm text-muted-foreground">Page {current} · {count} {count === 1 ? 'request' : 'requests'} on this page</p>
    <div className="flex gap-2">
      <Button type="button" variant="outline" disabled={busy || current <= 1} onClick={() => onPageChange(current - 1)}>Previous</Button>
      <Button type="button" variant="outline" disabled={busy || !data?.next} onClick={() => onPageChange(current + 1)}>Next</Button>
    </div>
  </nav>;
}
