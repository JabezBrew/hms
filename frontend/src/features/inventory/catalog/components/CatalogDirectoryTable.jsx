import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { displayText, ordinaryItem } from '../model';
import { categoryName, classification, itemCode, itemName } from '../presentation';

export function CatalogDirectoryTable({ rows, canManage, busy, onView, onAction }) {
  return <Table aria-label="Inventory catalog" selectionMode="none" size="sm" stickyColumn={1}>
    <TableHeader>
      <TableColumn id="item" isRowHeader>Item</TableColumn>
      <TableColumn id="classification">Category<span className="sr-only"> and classification</span></TableColumn>
      <TableColumn id="unit">Unit</TableColumn>
      <TableColumn id="status">Status</TableColumn>
      <TableColumn id="actions"><span className="sr-only">Actions</span></TableColumn>
    </TableHeader>
    <TableBody>
      {rows.map(item => {
        const name = itemName(item);
        return <TableRow key={item.id} id={item.id} textValue={name}>
          <TableCell className="min-w-[min(10rem,42cqi)] max-w-80 whitespace-normal [overflow-wrap:anywhere]">
            <p className="font-medium">{name}</p>
            <p className="mt-1 font-mono text-xs text-muted-foreground">{itemCode(item)} · Revision {item.version}</p>
          </TableCell>
          <TableCell className="min-w-32 max-w-72 whitespace-normal [overflow-wrap:anywhere]">
            <p>{categoryName(item)}</p>
            <p className="mt-1 text-xs text-muted-foreground">{classification(item)}{item.effective_controlled ? ' · Controlled' : ''}</p>
            {!['medication', 'supply', 'controlled_substance'].includes(item.item_type) && <p className="mt-1 text-xs text-muted-foreground">Stored classification: {displayText(item.item_type)}</p>}
          </TableCell>
          <TableCell className="min-w-24 max-w-48 whitespace-normal font-mono [overflow-wrap:anywhere]">{displayText(item.unit)}</TableCell>
          <TableCell><Badge variant="secondary">{item.is_active ? 'Active' : 'Retired'}</Badge></TableCell>
          <TableCell>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => onView(item.id)} aria-label={`View catalog details for ${name}`}>View details</Button>
              {canManage && <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="sm" disabled={busy} aria-label={`Catalog actions for ${name}`}>Actions</Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuGroup>
                    <DropdownMenuItem onSelect={() => onAction('correct', item)}>Correct catalog details</DropdownMenuItem>
                    {ordinaryItem(item) && <DropdownMenuItem onSelect={() => onAction(item.is_active ? 'retire' : 'reactivate', item)}>{item.is_active ? 'Review retirement' : 'Review reactivation'}</DropdownMenuItem>}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>}
            </div>
          </TableCell>
        </TableRow>;
      })}
    </TableBody>
  </Table>;
}
