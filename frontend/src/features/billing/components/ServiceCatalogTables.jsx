import Pencil from 'lucide-react/dist/esm/icons/square-pen.js';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';

const GHS_CURRENCY_FORMATTER = new Intl.NumberFormat('en-GH', {
  style: 'currency',
  currency: 'GHS',
  minimumFractionDigits: 2,
});

function formatCurrency(amount) {
  const value = typeof amount === 'string' ? parseFloat(amount) : amount;
  return GHS_CURRENCY_FORMATTER.format(Number.isFinite(value) ? value : 0);
}

function CatalogStatusBadge({ isActive }) {
  return (
    <span className={cn(
      'whitespace-nowrap rounded px-2 py-1 font-mono text-xs',
      isActive ? 'badge-chronicle-emerald' : 'bg-muted text-muted-foreground',
    )}>
      {isActive ? 'Active' : 'Inactive'}
    </span>
  );
}

function CatalogEditButton({ name, onClick }) {
  return (
    <Button type="button" variant="outline" size="sm" className="font-mono text-xs" aria-label={`Edit ${name}`} onClick={onClick}>
      <Pencil aria-hidden="true" className="mr-2 size-3" />
      Edit
    </Button>
  );
}

export function ServiceCatalogTable({ rows, targetServiceId, onEdit, onReviewPrice }) {
  if (!rows.length) return null;

  return (
    <Table aria-label="Services" selectionMode="none">
      <TableHeader>
        <TableColumn id="code">Code</TableColumn>
        <TableColumn id="service" isRowHeader>Service</TableColumn>
        <TableColumn id="base-price"><div className="text-end">Base Price</div></TableColumn>
        <TableColumn id="status">Status</TableColumn>
        {onEdit || onReviewPrice ? <TableColumn id="actions"><div className="text-end">Actions</div></TableColumn> : null}
      </TableHeader>
      <TableBody>
        {rows.map(service => (
          <TableRow
            key={service.id}
            id={service.id}
            textValue={service.name}
            className={service.id === targetServiceId ? 'bg-primary/5 ring-2 ring-primary/50 ring-inset' : undefined}
          >
            <TableCell className="min-w-24 max-w-40 font-mono text-xs [overflow-wrap:anywhere]">
              <span className="text-muted-foreground">{service.code || '—'}</span>
            </TableCell>
            <TableCell className="w-full min-w-40 [overflow-wrap:anywhere]">
              <p className="font-medium">{service.name}</p>
              <p className="text-xs text-muted-foreground">{service.category_name || 'Uncategorized'}</p>
            </TableCell>
            <TableCell>
              <div className="whitespace-nowrap text-end font-mono">{formatCurrency(service.base_price)}</div>
            </TableCell>
            <TableCell><CatalogStatusBadge isActive={service.is_active} /></TableCell>
            {onEdit || onReviewPrice ? (
              <TableCell>
                <div className="text-end">
                  {onEdit ? <CatalogEditButton name={service.name} onClick={(event) => onEdit(service, event.currentTarget)} /> : null}
                  {onReviewPrice && service.is_active ? (
                    <Button type="button" variant="outline" size="sm" aria-label={`Price versions for ${service.name}`} onClick={() => onReviewPrice(service)}>Price versions</Button>
                  ) : null}
                </div>
              </TableCell>
            ) : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function ServiceCategoryTable({ rows, onEdit }) {
  if (!rows.length) return null;

  return (
    <Table aria-label="Service categories" selectionMode="none">
      <TableHeader>
        <TableColumn id="category" isRowHeader>Category</TableColumn>
        <TableColumn id="status">Status</TableColumn>
        {onEdit ? <TableColumn id="actions"><div className="text-end">Actions</div></TableColumn> : null}
      </TableHeader>
      <TableBody>
        {rows.map(category => (
          <TableRow key={category.id} id={category.id} textValue={category.name}>
            <TableCell className="w-full min-w-40 [overflow-wrap:anywhere]">
              <p className="font-medium">{category.name}</p>
              {category.description ? <p className="line-clamp-1 text-xs text-muted-foreground">{category.description}</p> : null}
            </TableCell>
            <TableCell><CatalogStatusBadge isActive={category.is_active} /></TableCell>
            {onEdit ? (
              <TableCell>
                <div className="text-end">
                  <CatalogEditButton name={category.name} onClick={(event) => onEdit(category, event.currentTarget)} />
                </div>
              </TableCell>
            ) : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
