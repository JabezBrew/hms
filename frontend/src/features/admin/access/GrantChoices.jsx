import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAppointmentChoices } from './useAuthorityAppointment';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';

export function AppointmentChoices({ user, kind, search, enabled, selected, onSelect, excludeSelf = false }) {
  const result = useAppointmentChoices({ user, kind, search, enabled });
  const positions = kind === 'positions';
  const label = positions ? 'Positions' : 'Staff members';
  return <div className="grid min-w-0 gap-2">
    {result.error ? <div className="flex flex-wrap items-center gap-3">
      <p role="alert">{label} could not be loaded.</p>
      <Button type="button" variant="outline" onClick={result.retry}>Retry {label.toLowerCase()}</Button>
    </div> : !result.current ? <p role="status">Loading {label.toLowerCase()}…</p> : result.rows.length === 0
      ? <p role="status">No active {label.toLowerCase()} on this page.</p> : (
        <Table aria-label={label} size="sm" selectionMode="none" className="min-w-0!">
          <TableHeader>
            <TableColumn id="choice" isRowHeader>{positions ? 'Position' : 'Staff member'}</TableColumn>
            <TableColumn id="action"><span className="sr-only">Actions</span></TableColumn>
          </TableHeader>
          <TableBody>{result.rows.map(row => (
            <TableRow key={row.id} id={row.id} textValue={row.label}>
              <TableCell className="whitespace-normal [overflow-wrap:anywhere]">{row.label}
                <p className="text-xs text-muted-foreground">{positions ? row.unitName : row.userId}</p>
              </TableCell>
              <TableCell className="text-right">
                <Button type="button" size="sm" variant="outline" disabled={excludeSelf && row.userId === user.id} aria-pressed={selected?.id === row.id}
                  aria-label={positions ? `Select ${row.label}` : `Select ${row.label}, staff reference ${row.userId}`}
                  onClick={() => onSelect(row)}>Select</Button>
              </TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>)}
    <nav aria-label={`${label} pages`} className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" disabled={result.page === 1 || (!result.current && !result.error)} onClick={result.previous}>Previous</Button>
      <Button type="button" variant="outline" size="sm" disabled={!result.next} onClick={result.next}>Next</Button>
      <span className="text-sm text-muted-foreground">Page {result.page}</span>
    </nav>
  </div>;
}

export function StaffSearch({ search, onSearch }) {
  const id = useId();
  const [value, setValue] = useState(search);
  return <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); onSearch(value.trim()); }}>
    <div className="grid min-w-0 flex-1 gap-2">
      <Label htmlFor={id}>Search by staff name or reference</Label>
      <Input id={id} type="search" value={value} maxLength={120} onChange={event => setValue(event.target.value)} />
    </div>
    <Button type="submit" variant="outline">Search</Button>
  </form>;
}
