import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { LOCATION_TYPES, TEMPERATURE_ZONES } from '../model';

export function StorageLocationDirectoryTable({ rows, onSelect, disabled, canManage, onStock }) {
  return <Table aria-label="Storage locations" selectionMode="none" size="sm" stickyColumn={1}>
    <TableHeader>
      <TableColumn id="location" isRowHeader>Location</TableColumn>
      <TableColumn id="classification">Storage classification</TableColumn>
      <TableColumn id="status">Status</TableColumn>
      <TableColumn id="actions"><span className="sr-only">Actions</span></TableColumn>
    </TableHeader>
    <TableBody>
      {rows.map(location => {
        const stateAction = location.is_active ? 'retire' : 'reactivate';
        const stateLabel = location.is_active ? 'Retire' : 'Reactivate';

        return <TableRow key={location.id} id={location.id} textValue={location.name}>
          <TableCell className="max-w-72 whitespace-normal [overflow-wrap:anywhere]">
            <p className="font-medium">{location.name}</p>
            <p className="mt-1 text-xs text-muted-foreground">{location.code} · Version {location.version}</p>
          </TableCell>
          <TableCell className="max-w-64 whitespace-normal [overflow-wrap:anywhere]">
            <p>{LOCATION_TYPES[location.location_type] || location.location_type}</p>
            <p className="mt-1 text-xs text-muted-foreground">{TEMPERATURE_ZONES[location.temperature_zone] || location.temperature_zone}</p>
          </TableCell>
          <TableCell><Badge variant="secondary">{location.is_active ? 'Active' : 'Inactive'}</Badge></TableCell>
          <TableCell>
            <div className="flex flex-wrap gap-2">
              {onStock && location.is_active && <Button type="button" size="sm" variant="outline" onClick={() => onStock(location.id)} aria-label={`View stock at ${location.name}`}>View stock</Button>}
              {canManage ? <>
                <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onSelect({ action: 'rename', location })} aria-label={`Rename ${location.name}`}>Rename</Button>
                <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onSelect({ action: stateAction, location })} aria-label={`${stateLabel} ${location.name}`}>{stateLabel}</Button>
              </> : <span className="text-xs text-muted-foreground">View only</span>}
            </div>
          </TableCell>
        </TableRow>;
      })}
    </TableBody>
  </Table>;
}
