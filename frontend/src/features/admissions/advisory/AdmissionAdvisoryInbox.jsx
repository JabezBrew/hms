import { useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { useAuth } from '@/lib/auth';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { userHasCapability } from '@/shared/lib/access';
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope';
import { advisoryApi } from './api';
import { canUseAdmissionAdvisories } from './access';
import { advisoryKeys } from './keys';
import { ADVISORY_ROLES, ADVISORY_TYPES } from './model';

function advisoryLink(row) {
  const params = new URLSearchParams({
    visit: 'all', action: 'admission_follow_up', admission: row.admission_case_id, advisory: row.id,
  });
  return `/patients/${row.patient_id}/chronicle?${params}`;
}

function AdvisoryInboxPage({ scope }) {
  const [cursors, setCursors] = useState([null]);
  const query = { limit: 25, cursor: cursors.at(-1) || undefined };
  const page = useQuery({
    queryKey: advisoryKeys.inbox(scope, query),
    queryFn: ({ signal }) => advisoryApi.inbox(query, { signal }),
    retry: false,
    refetchOnMount: 'always',
  });
  const ready = page.isSuccess && page.isFetchedAfterMount && !page.isFetching;
  return <section aria-labelledby="admission-follow-up-inbox" className="mx-auto w-full min-w-0 max-w-6xl space-y-4 px-4 py-6 sm:px-6">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h2 id="admission-follow-up-inbox" className="font-heading text-xl font-semibold">Admission follow-up</h2>
      <Button type="button" size="sm" variant="outline" disabled={page.isFetching} onClick={() => page.refetch()}>Refresh follow-up</Button>
    </header>
    {page.isError && <p role="alert" className="text-sm text-destructive">Admission follow-up could not be loaded.</p>}
    {!ready && !page.isError && <p role="status" className="text-sm text-muted-foreground">Loading admission follow-up…</p>}
    {ready && (page.data.rows.length ? <Table aria-label="Pending admission follow-up" selectionMode="none" size="sm">
      <TableHeader>
        <TableColumn id="task" isRowHeader>Follow-up</TableColumn>
        <TableColumn id="patient">Patient</TableColumn>
        <TableColumn id="ward">Ward</TableColumn>
        <TableColumn id="team">Assigned team</TableColumn>
        <TableColumn id="review"><span className="sr-only">Actions</span></TableColumn>
      </TableHeader>
      <TableBody>{page.data.rows.map((row) => <TableRow key={row.id} id={row.id} textValue={ADVISORY_TYPES[row.task_type]}>
        <TableCell className="min-w-40 whitespace-normal">{ADVISORY_TYPES[row.task_type]}</TableCell>
        <TableCell className="min-w-32 whitespace-normal [overflow-wrap:anywhere]">{row.patient_display_name}</TableCell>
        <TableCell className="whitespace-normal [overflow-wrap:anywhere]">{row.current_ward_name}</TableCell>
        <TableCell>{ADVISORY_ROLES[row.assigned_role]}</TableCell>
        <TableCell><Button asChild size="sm" variant="outline"><Link to={advisoryLink(row)} aria-label={`Review ${ADVISORY_TYPES[row.task_type]} for ${row.patient_display_name}`}>Review</Link></Button></TableCell>
      </TableRow>)}</TableBody>
    </Table> : <p className="text-sm text-muted-foreground">No pending follow-up for your teams and wards.</p>)}
    {(cursors.length > 1 || (ready && page.data.cursor)) && <nav aria-label="Admission follow-up pages" className="flex gap-2">
      <Button type="button" variant="outline" size="sm" disabled={cursors.length === 1 || page.isFetching} onClick={() => setCursors((old) => old.slice(0, -1))}>Previous</Button>
      <Button type="button" variant="outline" size="sm" disabled={!ready || !page.data.cursor} onClick={() => setCursors((old) => [...old, page.data.cursor])}>Next</Button>
    </nav>}
  </section>;
}

export default function AdmissionAdvisoryInbox() {
  const { user } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  if (!isRustV2ApiMode() || !canUseAdmissionAdvisories(user, true)
    || !userHasCapability(user, 'clinical_documentation.view') || !userHasCapability(user, 'patient.demographics.view')
    || !user.accessContext.patient_visibility.includes('demographics') || network?.canRead !== true) return null;
  const scope = requestAuthorizationScope(user, transport);
  return <AdvisoryInboxPage key={scope} scope={scope} />;
}
