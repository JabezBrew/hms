import { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { validId, validTimestamp } from '../catalog/model';
import { transferActionLabels, transferActions, transferStatusLabel } from './commandModel';

const timeFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

function Reference({ value }) {
  return <span className="break-all font-mono text-xs text-muted-foreground">{validId(value) ? value : 'Request reference unavailable'}</span>;
}

function Item({ row }) {
  return <div className="grid min-w-0 gap-1">
    <p className="font-medium [overflow-wrap:anywhere]">{typeof row.item_name === 'string' && row.item_name.trim() ? row.item_name : 'Item name unavailable'}</p>
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-1 text-sm">
      <span className="sr-only">Quantity requested</span>
      <span>{Number.isSafeInteger(row.quantity) && row.quantity > 0 ? row.quantity : 'Exact quantity unavailable'}</span>
      <span className="sr-only">Recorded stock unit</span>
      <RecordedUnit value={row.requested_unit} />
    </div>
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
    {label && <p className="text-xs font-medium text-muted-foreground">{label}</p>}
    <p className="text-sm [overflow-wrap:anywhere]">{name ? <>Current label: {name}</> : 'Current label unavailable'}</p>
    <Reference value={id} />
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
  return <div className="hidden min-w-0 max-w-full @min-[54rem]:block">
    <Table aria-label="Transfer requests" selectionMode="none" stickyColumn={1}>
      <TableHeader>
        <TableColumn id="item" isRowHeader>Item / request</TableColumn>
        <TableColumn id="source">Source</TableColumn>
        <TableColumn id="destination">Destination</TableColumn>
        <TableColumn id="status">Status / requested</TableColumn>
        {actions.onReview && <TableColumn id="actions">Actions</TableColumn>}
      </TableHeader>
      <TableBody>{rows.map(row => <TableRow key={row.id} id={row.id}>
        <TableCell className="w-1/4 min-w-40 whitespace-normal">
          <Item row={row} />
          <Reference value={row.id} />
        </TableCell>
        <TableCell className="min-w-36 whitespace-normal">
          <Location id={row.from_location_id} locations={locations} />
        </TableCell>
        <TableCell className="min-w-36 whitespace-normal">
          <Location id={row.to_location_id} locations={locations} />
        </TableCell>
        <TableCell className="min-w-36 whitespace-normal">
          <div className="grid justify-items-start gap-1"><Status value={row.status} /><RecordedTime value={row.created_at} /></div>
        </TableCell>
        {actions.onReview && <TableCell className="w-44"><RowActions row={row} {...actions} /></TableCell>}
      </TableRow>)}</TableBody>
    </Table>
  </div>;
}

function MobileList({ rows, locations, ...actions }) {
  return <ul aria-label="Transfer request cards" className="grid min-w-0 gap-3 @min-[54rem]:hidden">
    {rows.map(row => <li key={row.id} className="grid min-w-0 gap-3 rounded-xl border bg-card p-3">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-[1_1_10rem]"><Item row={row} /></div>
        <div className="grid justify-items-end gap-1"><Status value={row.status} /><RecordedTime value={row.created_at} /></div>
      </div>
      <div className="grid min-w-0 gap-3 @md:grid-cols-2">
        <Location id={row.from_location_id} label="Source" locations={locations} />
        <Location id={row.to_location_id} label="Destination" locations={locations} />
      </div>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t pt-2">
        <div className="grid min-w-0 gap-1">
          <span className="text-xs text-muted-foreground">Request reference</span>
          <Reference value={row.id} />
        </div>
        {actions.onReview && <RowActions row={row} {...actions} />}
      </div>
    </li>)}
  </ul>;
}

export function RustTransferList({ transfers, locations = [], ...actions }) {
  const labels = new Map(locations.filter(row => validId(row?.id) && typeof row.name === 'string' && row.name.trim()).map(row => [row.id, row.name]));
  return <div className="@container grid min-w-0 gap-3">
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
