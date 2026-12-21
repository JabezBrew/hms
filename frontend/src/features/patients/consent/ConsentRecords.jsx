import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { consentScopes, formatConsentTime } from './model';

const statusLabels = { active: 'Active', revoked: 'Revoked', expired: 'Expired' };

export function ConsentRecords({ rows, canRevoke, onRevoke, paging }) {
  return <>
    {rows.length ? <Table stickyColumn={1} aria-label="Consent records" size="sm" selectionMode="none">
      <TableHeader>
        <TableColumn isRowHeader>Consent</TableColumn>
        <TableColumn>Expiration</TableColumn>
        <TableColumn>Status</TableColumn>
        <TableColumn>Actions</TableColumn>
      </TableHeader>
      <TableBody items={rows}>
        {(row) => <TableRow id={row.id}>
          <TableCell>
            <div className="min-w-36 max-w-80 whitespace-normal break-words">
              <div className="font-medium">{consentScopes[row.scope]}</div>
              <div>{row.purpose}</div>
              <time dateTime={row.created_at} className="text-muted-foreground">{formatConsentTime(row.created_at)}</time>
            </div>
          </TableCell>
          <TableCell>{formatConsentTime(row.expires_at)}</TableCell>
          <TableCell>{statusLabels[row.status]}</TableCell>
          <TableCell>{row.status === 'active' && <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={`Review revocation for ${consentScopes[row.scope]}`}
            disabled={!canRevoke}
            onClick={() => onRevoke(row)}
          >Revoke</Button>}</TableCell>
        </TableRow>}
      </TableBody>
    </Table> : <p className="text-sm text-muted-foreground">No consent records.</p>}
    {(paging.previous || paging.next) && <nav aria-label="Consent pages" className="flex justify-between gap-2">
      <Button type="button" variant="outline" disabled={!paging.previous} onClick={paging.onPrevious}>Previous</Button>
      <Button type="button" variant="outline" disabled={!paging.next} onClick={paging.onNext}>Next</Button>
    </nav>}
  </>;
}
