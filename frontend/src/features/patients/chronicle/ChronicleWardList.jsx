import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.js';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import Users from 'lucide-react/dist/esm/icons/users.js';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useWardBoard, useWardBoardContext } from '@/features/ward-board/hooks';
import { useWardDraftCounts } from '@/features/clinical-notes/noteDraftSession';
import { cn } from '@/lib/utils';

function WardPage({ wardId, wardName, patientId, admissionId, onBeforeLeave, onOpenWardBoard, compact, navigationPaused }) {
  const navigate = useNavigate();
  const draftCount = useWardDraftCounts(wardId);
  const { state } = useLocation();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [page, setPage] = useState(() => {
    const requested = state?.chronicleWardPage;
    return Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
  });
  const board = useWardBoard({ ward_id: wardId, page, page_size: 10 }, {
    placeholderData: undefined,
    staleTime: 0,
    refetchOnMount: 'always',
  });
  // Don't reuse an earlier page, another ward's rows, or a previous grant.
  const data = board.isFetchedAfterMount && !board.isError ? board.data : null;
  const rows = data?.results ?? [];
  const inconsistent = rows.some(row => !row.patient_id || !row.admission_id || row.ward_id !== wardId);
  const current = data?.resolved_page ?? page;
  const index = rows.findIndex(row => row.patient_id === patientId && row.admission_id === admissionId);
  const next = index >= 0 && !inconsistent ? rows[index + 1] : null;

  function select(row) {
    if (navigationPaused || row.patient_id === patientId || !onBeforeLeave()) return;
    setPopoverOpen(false);
    const search = new URLSearchParams({ wardAdmission: row.admission_id });
    if (draftCount(row)) search.set('action', 'note');
    navigate({
      pathname: `/patients/${encodeURIComponent(row.patient_id)}/chronicle`,
      search: search.toString(),
    }, { state: { chronicleWardPage: current } });
  }

  const list = (
    <nav aria-label="Ward patients" className="flex min-w-0 flex-col gap-1 p-2">
      <div className="flex items-center justify-between gap-2 px-2 py-1">
        <h2 className="text-sm font-semibold [overflow-wrap:anywhere]">{wardName || 'Ward patients'}</h2>
        <Button type="button" variant="ghost" size="sm" disabled={navigationPaused} onClick={onOpenWardBoard} aria-label="Open Ward Board" className="pointer-coarse:min-h-10 px-1 text-xs text-primary">Board</Button>
      </div>
      {navigationPaused && <p className="px-2 text-sm text-muted-foreground">Close the current panel to switch patients.</p>}
      {board.isError || inconsistent ? (
        <div className="p-2 text-sm" role="status">Ward list unavailable.
          <Button type="button" variant="link" onClick={() => board.refetch()}>Retry</Button>
        </div>
      ) : !data ? <p className="p-2 text-sm text-muted-foreground" role="status">Loading ward…</p>
        : rows.length === 0 ? <p className="p-2 text-sm text-muted-foreground">No patients on this page.</p>
          : rows.map(row => {
            const drafts = draftCount(row);
            const selected = row.patient_id === patientId && row.admission_id === admissionId;
            return (
              <button type="button" key={row.admission_id} aria-current={selected ? 'page' : undefined}
                disabled={navigationPaused || row.patient_id === patientId} onClick={() => select(row)}
                className={cn('flex min-h-12 items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring',
                  selected && 'bg-secondary text-primary')}>
                <span className={cn('max-w-[38%] shrink-0 rounded-md px-1.5 py-1 font-mono text-xs [overflow-wrap:anywhere]',
                  selected ? 'bg-primary text-primary-foreground' : 'bg-muted')}>
                  {row.bed_label || 'No bed'}
                </span>
                <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                  {row.patient_name}
                  {drafts > 0 && <span className="block text-xs text-primary">Drafts ({drafts})</span>}
                  <span className="block font-mono text-xs font-normal text-muted-foreground">{row.medical_record_number}</span>
                </span>
              </button>
            );
          })}
      {(data?.next || data?.previous) && (
        <div className="flex items-center justify-between gap-1 pt-2">
          <Button type="button" variant="ghost" size="icon" className="pointer-coarse:size-10" aria-label="Previous ward page" disabled={!data.previous} onClick={() => setPage(current - 1)}><ChevronLeft /></Button>
          <span className="text-xs">Page {current}</span>
          <Button type="button" variant="ghost" size="icon" className="pointer-coarse:size-10" aria-label="Next ward page" disabled={!data.next} onClick={() => setPage(current + 1)}><ChevronRight /></Button>
        </div>
      )}
    </nav>
  );
  const advance = !navigationPaused && next && (
    <Button type="button" variant="outline" size="sm" className="pointer-coarse:min-h-10" onClick={() => select(next)}>Next patient <ChevronRight /></Button>
  );
  return (
    <>
      {!compact && <aside className="print:hidden hidden w-[clamp(11.5rem,17vw,14rem)] shrink-0 border-r bg-sidebar lg:block">
        <div className="chronicle-sticky-pane chronicle-scrollbar sticky flex flex-col gap-3 overflow-y-auto pb-5">
          {list}
          {advance && <div className="px-3">{advance}</div>}
        </div>
      </aside>}
      <div className={cn('chronicle-ward-switch print:hidden flex items-center justify-between gap-2 border-b bg-sidebar px-3 py-1 pointer-coarse:py-0', compact ? 'md:sticky md:top-14 md:z-20' : 'lg:hidden')}>
        <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="min-w-0 pointer-coarse:min-h-10"><Users /><span className="truncate">{wardName || 'Ward patients'}</span></Button>
          </PopoverTrigger>
          <PopoverContent align="start" sideOffset={6} collisionPadding={12} className="print:hidden max-h-[min(65dvh,calc(100dvh-8rem))] w-[min(20rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain bg-card p-0 shadow-[var(--shadow-card)]">{list}</PopoverContent>
        </Popover>
        {advance}
      </div>
    </>
  );
}

export default function ChronicleWardList({ wardId, wardName, ...props }) {
  const context = useWardBoardContext({ refetchOnMount: 'always', retry: false });
  if (!wardId || wardId === 'all' || context.isError || !context.isFetchedAfterMount) return null;
  const assignment = context.data?.assigned_wards?.find(ward => ward.ward_id === wardId);
  if (!assignment && !context.data?.can_view_all_wards) return null;
  return <WardPage key={wardId} wardId={wardId} wardName={assignment?.ward_name || wardName} {...props} />;
}
