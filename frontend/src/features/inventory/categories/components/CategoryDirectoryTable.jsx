import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { displayText } from '../model';

export function CategoryDirectoryTable({ rows, onView }) {
  return <Table aria-label="Inventory categories" selectionMode="none" size="sm" stickyColumn={1}>
    <TableHeader>
      <TableColumn id="category" isRowHeader>Category</TableColumn>
      <TableColumn id="parent">Direct parent</TableColumn>
      <TableColumn id="status">Status</TableColumn>
      <TableColumn id="actions"><span className="sr-only">Actions</span></TableColumn>
    </TableHeader>
    <TableBody>
      {rows.map(category => {
        const name = displayText(category.name);
        return <TableRow key={category.id} id={category.id} textValue={name}>
          <TableCell className="min-w-[min(10rem,42cqi)] max-w-80 whitespace-normal [overflow-wrap:anywhere]">
            <p className="font-medium">{name}</p>
            <p className="mt-1 whitespace-pre-wrap font-mono text-xs text-muted-foreground">{category.code} · Revision {category.version}</p>
          </TableCell>
          <TableCell className="min-w-32 max-w-72 whitespace-normal [overflow-wrap:anywhere]">{category.parent_id === null ? 'No direct parent' : 'Recorded direct parent'}</TableCell>
          <TableCell><Badge variant="secondary">{category.is_active ? 'Active' : 'Retired'}</Badge></TableCell>
          <TableCell><Button type="button" variant="outline" size="sm" onClick={() => onView(category.id)} aria-label={`View category details for ${name}`}>View details</Button></TableCell>
        </TableRow>;
      })}
    </TableBody>
  </Table>;
}
