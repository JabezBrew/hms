import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { parentLabel, UNIT_TYPES } from '../model';

export function OrganizationDirectoryTable({ rows, onSelect, disabled }) {
  return (
    <Table aria-label="Organization units" selectionMode="none" stickyColumn={1}>
      <TableHeader>
        <TableColumn id="unit" isRowHeader>Unit</TableColumn>
        <TableColumn id="type-and-parent">Type and parent</TableColumn>
        <TableColumn id="status">Status</TableColumn>
        <TableColumn id="actions"><span className="sr-only">Actions</span></TableColumn>
      </TableHeader>
      <TableBody>
        {rows.map(unit => {
          const lifecycleAction = unit.is_active ? 'retire' : 'reactivate';
          const lifecycleLabel = unit.is_active ? 'Retire' : 'Reactivate';

          return (
            <TableRow key={unit.id} id={unit.id} textValue={unit.name}>
              <TableCell className="min-w-32 max-w-72 whitespace-normal [overflow-wrap:anywhere]">
                <p className="font-medium">{unit.name}</p>
                <p className="mt-1 text-xs text-muted-foreground">{unit.code} · Version {unit.version}</p>
              </TableCell>
              <TableCell className="min-w-32 max-w-64 whitespace-normal [overflow-wrap:anywhere]">
                <p>{UNIT_TYPES[unit.unit_type]}</p>
                <p className="mt-1 text-xs text-muted-foreground">{parentLabel(unit)}</p>
              </TableCell>
              <TableCell>
                <Badge variant={unit.is_active ? "secondary" : "outline"}>{unit.is_active ? 'Active' : 'Inactive'}</Badge>
              </TableCell>
              <TableCell>
                <div className="flex flex-wrap justify-end gap-1.5">
                  <Button type="button" size="sm" variant="outline" disabled={disabled}
                    onClick={() => onSelect({ action: 'rename', unit })}
                    aria-label={`Rename ${unit.name}`}>
                    Rename
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={disabled}
                    onClick={() => onSelect({ action: lifecycleAction, unit })}
                    aria-label={`${lifecycleLabel} ${unit.name}`}>
                    {lifecycleLabel}
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
