import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PageState } from '@/shared/components/page/PageState';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { observationAdmitted, useObservationQuery } from '../../ordered-definition/readScope';
import { CatalogPagination } from '../components/CatalogDirectory';
import { currentDefinitionRead, definitionApi } from './api';
import { RevisionEvidence } from './DefinitionEvidence';
const key = (...facts) => ['laboratory', 'test-definitions', ...facts.map(value => hashQueryValue(JSON.stringify(value)))];
function ExactRevision({ id, revisionId, access, onClose, captureReturnFocus }) {
  const restoreFocus = useRef(null);
  const query = useObservationQuery({ queryKey: key('revision', id, revisionId), readOwner: { kind: 'definition-revision', id, revisionId }, enabled: access.readReady,
    read: signal => definitionApi.revision(id, revisionId, { signal }), gcTime: 0 });
  const current = query.observationCurrent && currentDefinitionRead(query.data?.value);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}><DialogContent className="flex max-h-[90dvh] min-w-0 flex-col overflow-hidden sm:max-w-2xl" onOpenAutoFocus={() => { restoreFocus.current = captureReturnFocus(); }} onCloseAutoFocus={event => { event.preventDefault(); restoreFocus.current?.(); restoreFocus.current = null; }}>
    <DialogHeader><DialogTitle>Recorded test definition revision</DialogTitle><DialogDescription>Read-only evidence for this exact test and revision.</DialogDescription></DialogHeader>
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">{query.isFetching ? <PageState fullHeight={false} variant="loading" title="Loading exact revision" /> : current ? <RevisionEvidence value={query.data.value} /> : <PageState fullHeight={false} variant="error" title="Revision unavailable" description="Earlier content stays hidden until this exact protected record is confirmed." action={() => query.refetch()} />}</div>
    <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Close revision</Button></DialogFooter>
  </DialogContent></Dialog>;
}
export function DefinitionHistory({ id, access, captureReturnFocus }) {
  const [paging, setPaging] = useState({ cursors: [null], page: 0 }), [selected, setSelected] = useState(null);
  const cursor = paging.cursors[paging.page], params = { limit: 25, ...(cursor ? { cursor } : {}) };
  const query = useObservationQuery({ queryKey: key('history', id, params), readOwner: { kind: 'definition-history', id, ...params }, enabled: access.readReady,
    read: signal => definitionApi.history(id, { ...params, signal }), gcTime: 0 });
  const current = query.observationCurrent && currentDefinitionRead(query.data?.value), page = current ? query.data.value : null;
  return <section className="flex min-w-0 flex-col gap-4"><div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-heading text-lg">Definition recording history</h3><Button type="button" variant="outline" disabled={query.isFetching} onClick={() => query.refetch()}>Refresh definition history</Button></div>
    <p className="text-sm text-muted-foreground">Definition commands only. Availability history is separate. Neither history confirms an unknown command.</p>
    {query.isFetching ? <PageState fullHeight={false} variant="loading" title="Loading definition history" /> : !current ? <PageState fullHeight={false} variant="error" title="Definition history unavailable" action={() => query.refetch()} /> : page.data.length === 0 ? <PageState fullHeight={false} variant="empty" title="No definition records on this page" />
      : <Table aria-label="Test definition recording history" selectionMode="none"><TableHeader><TableColumn id="action" isRowHeader>Record</TableColumn><TableColumn id="version">Catalog versions</TableColumn><TableColumn id="revision">Revision</TableColumn></TableHeader><TableBody items={page.data}>{row => <TableRow id={row.id} textValue={`${row.action} ${row.after_version}`}><TableCell>{row.action === 'create' ? 'Created' : row.changed ? 'Corrected' : 'Unchanged'}<p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">{row.recorded_at}</p></TableCell><TableCell className="font-mono">{row.before_version ?? 'None'} → {row.after_version}</TableCell><TableCell><Button type="button" variant="outline" size="sm" onClick={() => { if (observationAdmitted(query.data) && currentDefinitionRead(page)) setSelected(row.id); }}>View recorded revision</Button></TableCell></TableRow>}</TableBody></Table>}
    <CatalogPagination label="Definition history pages" page={paging.page} hasNext={Boolean(page?.page.has_next)} busy={!current || query.isFetching} onPrevious={() => { if (observationAdmitted(query.data)) setPaging(old => ({ ...old, page: Math.max(0, old.page - 1) })); }} onNext={() => { const next = page?.page.next_cursor; if (next && observationAdmitted(query.data) && currentDefinitionRead(page)) setPaging(old => ({ cursors: [...old.cursors.slice(0, old.page + 1), next], page: old.page + 1 })); }} />
    {selected && current && <ExactRevision {...{ id, access, captureReturnFocus }} revisionId={selected} onClose={() => setSelected(null)} />}
  </section>;
}
