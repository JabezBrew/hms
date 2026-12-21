import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { validDuration } from '../model';
import { serviceCode, serviceName } from '../presentation';

export function ServiceDirectoryTable({ rows, onSelect, disabled, canManage }) {
  return (
    <Table aria-label="Bookable services" selectionMode="none" stickyColumn={1}>
      <TableHeader>
        <TableColumn id="service" isRowHeader>Service</TableColumn>
        <TableColumn id="duration">Default duration</TableColumn>
        <TableColumn id="status">Status</TableColumn>
        <TableColumn id="actions"><span className="sr-only">Actions</span></TableColumn>
      </TableHeader>
      <TableBody>
        {rows.map(service => {
          const name = serviceName(service);
          const lifecycleAction = service.is_active ? 'retire' : 'reactivate';
          const lifecycleLabel = service.is_active ? 'Retire' : 'Reactivate';
          return (
            <TableRow key={service.id} id={service.id} textValue={name}>
              <TableCell className="min-w-36 max-w-80 whitespace-normal [overflow-wrap:anywhere]">
                <p className="font-medium">{name}</p>
                <p className="mt-1 text-xs text-muted-foreground">{serviceCode(service)} · Version {service.version}</p>
              </TableCell>
              <TableCell className="whitespace-normal">
                <p>{service.default_duration_minutes} minutes</p>
                {!validDuration(service.default_duration_minutes) && (
                  <p className="mt-1 text-xs text-muted-foreground">Historical duration; choose a supported value when editing.</p>
                )}
              </TableCell>
              <TableCell><Badge variant={service.is_active ? 'secondary' : 'outline'}>{service.is_active ? 'Active' : 'Retired'}</Badge></TableCell>
              <TableCell>
                {canManage ? (
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onSelect({ action: 'metadata', service })} aria-label={`Edit details for ${name}`}>
                      Edit details
                    </Button>
                    <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onSelect({ action: lifecycleAction, service })} aria-label={`${lifecycleLabel} ${name}`}>
                      {lifecycleLabel}
                    </Button>
                  </div>
                ) : <span className="text-xs text-muted-foreground">View only</span>}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
