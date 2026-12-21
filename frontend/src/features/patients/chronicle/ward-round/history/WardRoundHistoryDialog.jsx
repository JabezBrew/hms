import { useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PageState } from '@/shared/components/page/PageState';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { NotePatientContext } from '@/features/clinical-notes/NotePatientContext';
import { useWorkspaceDialogFocus } from '../../../components/workspaceDialogFocus';
import { isHistoryObservationCurrent, readWardRoundHistory } from './api';
import { historyKeys } from './keys';
import { validHistoryId } from './model';
import { useHistoryAccess } from './useHistoryAccess';

const sectionLabels = [['interval_history', 'Interval history'], ['examination', 'Examination'], ['assessment', 'Assessment'], ['plan', 'Plan']];
function HistoryEvidence({ detail }) {
  return <article className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-y py-2 text-xs">
      <span className="font-medium text-foreground">Completed · Read only</span>
      <span className="tabular-nums text-muted-foreground">Version {detail.version}</span>
      <span className="min-w-0 tabular-nums text-muted-foreground [overflow-wrap:anywhere]">Signed <time dateTime={detail.signedAt}>{new Date(detail.signedAt).toLocaleString()}</time></span>
    </div>
    <section aria-label="Saved narrative" className="space-y-1">
      <h3 className="font-heading text-base font-semibold">Saved narrative</h3>
      <p className="whitespace-pre-wrap text-sm leading-6 [overflow-wrap:anywhere]">{detail.narrative === null || detail.narrative === '' ? 'No narrative was recorded.' : detail.narrative}</p>
    </section>
    <section aria-label="Recorded sections" className="space-y-2 border-t pt-3">
      <h3 className="font-heading text-base font-semibold">Recorded sections</h3>
      <dl className="space-y-2">
        {sectionLabels.map(([key, label]) => (
          <div key={key} className="grid gap-x-4 sm:grid-cols-[8rem_minmax(0,1fr)]">
            <dt className="text-sm font-medium leading-6 text-muted-foreground">{label}</dt>
            <dd className="whitespace-pre-wrap text-sm leading-6 [overflow-wrap:anywhere]">
              {detail.sections[key] === null || detail.sections[key] === '' ? 'Not recorded' : detail.sections[key]}
            </dd>
          </div>
        ))}
      </dl>
      {detail.sections.clinical_readiness_blockers.length > 0 && <div className="space-y-1"><h4 className="text-xs font-medium text-muted-foreground">Recorded readiness notes</h4><p className="whitespace-pre-wrap text-sm leading-6 [overflow-wrap:anywhere]">{detail.sections.clinical_readiness_blockers.join('\n')}</p></div>}
    </section>
    {detail.artifacts.length > 0 && <section aria-label="Action results" className="space-y-2 border-t pt-3">
      <h3 className="font-heading text-base font-semibold">Action results</h3>
      <ul className="list-disc space-y-2 pl-5 text-sm">
        {detail.artifacts.map(({ key, title }) => <li key={key} className="whitespace-pre-wrap [overflow-wrap:anywhere]">{title.trim() ? title : 'Title not recorded'}</li>)}
      </ul>
    </section>}
  </article>;
}
function HistoryFrame({ patient, onOpenChange, children }) {
  const { ref, onCloseAutoFocus } = useWorkspaceDialogFocus();
  return <Dialog open onOpenChange={onOpenChange}><DialogContent ref={ref} onCloseAutoFocus={onCloseAutoFocus} aria-modal="true" className="flex max-h-[90dvh] min-w-0 flex-col overflow-hidden sm:max-w-3xl motion-reduce:animate-none">
    <DialogHeader className="shrink-0 gap-1 pr-6 text-left [overflow-wrap:anywhere]"><DialogTitle>Completed Ward round</DialogTitle><DialogDescription>{patient ? `${patient.name} · ${patient.code}` : 'Read-only historical clinical record'}</DialogDescription></DialogHeader>
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain pr-1">{children}</div>
    <DialogFooter className="shrink-0 border-t pt-4"><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Close record</Button></DialogFooter>
  </DialogContent></Dialog>;
}
function HistoryWorkspace({ patientId, roundId, scope }) {
  const capture = useScopedNotifications('ward-round-history');
  const query = useQuery({ queryKey: historyKeys.detail(scope, patientId, roundId),
    queryFn: async ({ signal }) => {
      const lease = capture();
      if (!lease.isCurrent()) throw new DOMException('Aborted', 'AbortError');
      const detail = await readWardRoundHistory(patientId, roundId, { signal });
      if (!lease.isCurrent()) throw new DOMException('Aborted', 'AbortError');
      return detail;
    }, retry: false, staleTime: 0, gcTime: 0, refetchOnMount: 'always', structuralSharing: false,
  });
  const refresh = () => { if (capture().isCurrent()) void query.refetch(); };
  const ready = query.isFetchedAfterMount && !query.isFetching && !query.isError
    && query.data?.patientId === patientId && query.data?.id === roundId && isHistoryObservationCurrent(query.data);
  if (query.isError || (!query.isFetching && query.isFetchedAfterMount && !ready)) {
    return <PageState fullHeight={false} variant="error" title={query.error?.status === 403 ? 'Round access denied' : 'Round unavailable'} description="Current access and the saved record could not be confirmed. Previously loaded content is hidden." action={refresh} />;
  }
  return ready ? <HistoryEvidence detail={query.data} /> : <PageState fullHeight={false} variant="loading" title="Loading protected Ward round" />;
}
export default function WardRoundHistoryDialog({ open, onOpenChange, entry }) {
  const patient = useContext(NotePatientContext);
  const access = useHistoryAccess();
  if (!open) return null;
  const canOpen = access.canRead && validHistoryId(patient?.id) && validHistoryId(entry?.id)
    && (entry.patient_id == null || entry.patient_id === patient.id);
  return <HistoryFrame patient={canOpen ? patient : null} onOpenChange={onOpenChange}>
    {canOpen
      ? <HistoryWorkspace key={JSON.stringify([access.scope, patient.id, entry.id])} patientId={patient.id} roundId={entry.id} scope={access.scope} />
      : <PageState fullHeight={false} variant="error" title="Round access unavailable" description="Refresh current clinical access from the Chronicle before opening this record." />}
  </HistoryFrame>;
}
