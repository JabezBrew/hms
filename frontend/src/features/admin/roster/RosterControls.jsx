import { Button } from '@/components/ui/button';
import { PageState } from '@/shared/components/page/PageState';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { dutyCategories, shiftTime } from './model';

export function RosterPageControls({ page, label, disabled }) {
  if (!page.hasPrevious && !page.hasNext) return null;
  return <nav aria-label={`${label} pages`} className="flex flex-wrap gap-2">
    <Button type="button" variant="outline" onClick={page.previous} disabled={disabled || page.loading || !page.hasPrevious}>Previous page</Button>
    <Button type="button" variant="outline" onClick={page.next} disabled={disabled || page.loading || !page.hasNext}>Next page</Button>
  </nav>;
}

export function RosterReadState({ page, label, empty, children }) {
  if (page.loading) return <PageState variant="loading" title={`Loading ${label}`} fullHeight={false} />;
  if (page.error) return <PageState variant="error" title={`Could not load ${label}`} action={page.retry} fullHeight={false} />;
  return page.rows.length ? children : <p className="text-sm text-muted-foreground">{empty}</p>;
}

export function RosterTable({ rows, label, showStatus, renderAction }) {
  return <Table aria-label={label} size="sm" stickyColumn={1}>
    <TableHeader>
      <TableColumn isRowHeader>Practitioner</TableColumn>
      <TableColumn>Duty</TableColumn>
      <TableColumn>Starts (UTC)</TableColumn>
      <TableColumn>Ends (UTC)</TableColumn>
      {showStatus && <TableColumn>Status</TableColumn>}
      {renderAction && <TableColumn>Actions</TableColumn>}
    </TableHeader>
    <TableBody items={rows} dependencies={[showStatus, renderAction]}>{row => <TableRow id={row.id}>
      <TableCell className="min-w-36 max-w-56 [overflow-wrap:anywhere]">{row.practitioner_name}{row.team_shift && <span className="block text-xs text-muted-foreground">{row.team_shift.team_name}</span>}</TableCell>
      <TableCell className="min-w-32 max-w-56 [overflow-wrap:anywhere]">{row.duty_type_name}<span className="block text-xs text-muted-foreground">{dutyCategories[row.duty_type_category]}</span></TableCell>
      <TableCell className="min-w-30 text-balance tabular-nums"><time dateTime={row.starts_at}>{shiftTime(row.starts_at)}</time></TableCell>
      <TableCell className="min-w-30 text-balance tabular-nums"><time dateTime={row.ends_at}>{shiftTime(row.ends_at)}</time></TableCell>
      {showStatus && <TableCell>{row.status === 'published' ? 'Published' : 'Draft'}</TableCell>}
      {renderAction && <TableCell>{renderAction(row)}</TableCell>}
    </TableRow>}</TableBody>
  </Table>;
}

export function DutyTypeTable({ rows }) {
  return <Table aria-label="Duty types" size="sm" stickyColumn={1} className="min-w-0!">
    <TableHeader>
      <TableColumn isRowHeader>Duty</TableColumn>
      <TableColumn>Code</TableColumn>
      <TableColumn>Category</TableColumn>
    </TableHeader>
    <TableBody items={rows}>{row => <TableRow id={row.id}>
      <TableCell className="[overflow-wrap:anywhere]">{row.name}</TableCell>
      <TableCell className="font-mono [overflow-wrap:anywhere]">{row.code}</TableCell>
      <TableCell>{dutyCategories[row.category]}</TableCell>
    </TableRow>}</TableBody>
  </Table>;
}
