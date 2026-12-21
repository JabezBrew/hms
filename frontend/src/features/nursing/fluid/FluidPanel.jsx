import { useCallback, useLayoutEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useFluidBalanceDay } from '@/features/nursing/hooks/useFluidBalanceDay';
import { FluidValuesFields } from './FluidValuesFields';
import { fluidTime } from './model';
import { useCreateObservation } from './useCreateObservation';
import { FluidHistoryDialog } from './FluidHistoryDialog';
import { FluidChangeDialog } from './FluidChangeDialog';
import { FluidMetadataDetails } from './FluidMetadataDetails';
import { FluidAssessmentCard } from './FluidAssessmentCard';
import { fluidDayScope, useFluidContext, useFluidObservations, useFluidSummary } from './hooks';
import { useFluidAccess } from './useFluidAccess';
import { FluidUnavailable } from './FluidUnavailable';
function CreateObservation({ controller, canSubmit }) {
  const { form, setForm, validation, write, locked, submit, another } = controller;
  return <section aria-label="Record fluid observation" className="grid min-w-0 gap-3">
    <div>
      <h3 className="font-medium">Record intake or output</h3>
      <p className="text-sm text-muted-foreground">Both volumes, categories and notes can be recorded together.</p>
    </div>
    <FluidValuesFields value={form} onChange={setForm} disabled={locked} />{(validation || write.error) && <p role="alert" className="text-sm text-destructive">{validation || write.error.message}</p>}{write.saved && <><p role="status" className="text-sm">Fluid observation saved.</p><Button type="button" variant="outline" disabled={!canSubmit} onClick={another}>Start another observation</Button></>}
    {!write.saved && <Button type="button" disabled={write.busy || !canSubmit} onClick={submit}>{write.busy ? 'Saving…' : write.unknown ? 'Retry exact observation' : 'Record fluid observation'}</Button>}
  </section>;
}
function Workspace({ open, onClose, patient, admission, allowEntry = true, onFluidRecorded, access, onDenied, patientHistory = false, renderMobileContextDock }) {
  const patientId = patient?.local_data?.id || patient?.id; const admissionId = admission?.id;
  const patientCode = patient?.local_data?.medical_record_number || patient?.local_data?.patient_code || patient?.medical_record_number || patient?.patient_code;
  const today = useFluidBalanceDay({ utc: true, enabled: open }); const [includeVoided, setIncludeVoided] = useState(false); const [allHistory, setAllHistory] = useState(patientHistory); const [day, setDay] = useState(null); const selectedDay = day || today; const [selected, setSelected] = useState(null); const [history, setHistory] = useState(null);
  const scope = allHistory ? { patient_id: patientId, ...(admissionId ? { admission_case_id: admissionId } : {}), descending: true } : fluidDayScope(patientId, admissionId, selectedDay); const rows = useFluidObservations({ ...scope, include_closed: includeVoided }, open && Boolean(patientId)); const summary = useFluidSummary(scope, open && Boolean(patientId));
  const context = useFluidContext({ patient_id: patientId, admission_case_id: admissionId }, open && Boolean(admissionId));
  const denied = [rows.error, summary.error, context.error].some((error) => error?.status === 403);
  useLayoutEffect(() => { if (denied) onDenied(); }, [denied, onDenied]);
  const contextReady = context.isFetchedAfterMount && !context.isError && Boolean(context.data);
  const canWrite = access.canWrite;
  const canCreate = canWrite && allowEntry && Boolean(admissionId) && contextReady && context.data.can_record_observation;
  const canRetry = canWrite && Boolean(admissionId) && contextReady;
  const saved = () => { try { onFluidRecorded?.(); } catch { /* The confirmed write and shared refresh remain valid. */ } };
  const create = useCreateObservation(admissionId, patientId, saved, { canCreate, canRetry });
  const close = () => { if (!create.write.busy) onClose(); };
  if (denied) return <FluidUnavailable {...{ open, onClose }} />;
  return <><Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}><DialogContent className="flex max-h-[94dvh] min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl" onEscapeKeyDown={(event) => { if (create.write.busy) event.preventDefault(); }} onInteractOutside={(event) => { if (create.write.busy) event.preventDefault(); }}>
    <DialogHeader className="shrink-0 gap-1 border-b px-4 py-3 pr-12 text-left sm:pl-5">
      <DialogTitle>Fluid balance</DialogTitle>
      <DialogDescription className="[overflow-wrap:anywhere]">
        {patient?.name || patient?.display_name || 'Patient Chronicle'}
        {patientCode && ` · ${patientCode}`} · {admissionId ? 'Selected admission' : 'Patient history'} · Times in UTC
      </DialogDescription>
    </DialogHeader>
    <div className="grid min-h-0 min-w-0 grid-cols-1 gap-4 overflow-y-auto overscroll-contain p-4 [overflow-wrap:anywhere] sm:px-5 lg:grid-cols-2 lg:gap-5">
      <div className="grid min-w-0 content-start gap-3">
      <div className="grid gap-2"><Label htmlFor="fluid-selected-day">Observation date (UTC)</Label><Input id="fluid-selected-day" type="date" disabled={allHistory} max={today} value={selectedDay} onChange={(e) => { if (e.target.value) setDay(e.target.value); }} /></div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => setAllHistory((value) => !value)}>{allHistory ? 'Review selected day' : 'Review all history'}</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setIncludeVoided((value) => !value)}>{includeVoided ? 'Hide voided observations' : 'Show voided observations'}</Button>
      </div>
      {summary.isError ? <p role="alert" className="text-sm text-destructive">Complete totals could not be loaded. <Button variant="outline" onClick={() => summary.refetch()}>Refresh totals</Button></p> : !summary.isFetchedAfterMount || summary.isFetching || !summary.data ? <p role="status">Loading complete totals…</p> : <section aria-label="Complete fluid totals" className="grid grid-cols-3 gap-2 rounded-lg bg-muted/50 p-3">{[['Intake', summary.data.total_intake_ml], ['Output', summary.data.total_output_ml], ['Net balance', summary.data.net_ml]].map(([label, amount]) => <div key={label}><p className="text-xs text-muted-foreground">{label}</p><p className="mt-1 text-lg font-semibold tabular-nums">{amount} <span className="text-xs font-normal">ml</span></p></div>)}<p className="col-span-3 text-xs text-muted-foreground">{summary.data.entry_count} effective {summary.data.entry_count === 1 ? 'observation' : 'observations'} · complete {allHistory ? 'selected history' : 'selected day'}</p></section>}
      {allHistory ? <p className="rounded-xl border p-4 text-sm text-muted-foreground">All history includes effective observations in this authorized {admissionId ? 'selected admission' : 'patient history'}. Choose a specific UTC day for threshold monitoring.</p> : <FluidAssessmentCard admissionId={admissionId} date={selectedDay} enabled={open} onDenied={onDenied} />}
      {rows.isError ? <p role="alert" className="text-sm text-destructive">Observations could not be completely loaded. <Button variant="outline" onClick={() => rows.refetch()}>Refresh observations</Button></p> : !rows.isFetchedAfterMount || rows.isFetching ? <p role="status">Loading observations…</p> : rows.data?.pages[0]?.rows.length === 0 ? <p className="text-sm text-muted-foreground">No effective observations in this selected period.</p> : <ul aria-label="Fluid observations" className="grid min-w-0 divide-y">{rows.data?.pages.flatMap((page) => page.rows).map((row) => <li key={row.id} className="grid min-w-0 gap-2 py-3"><p className="text-sm font-medium">{fluidTime(row.values.recorded_at)}{!row.current ? ' · Voided · excluded from totals' : ''}</p><p className="text-sm">Intake {row.values.intake_ml} ml · Output {row.values.output_ml} ml</p><FluidMetadataDetails values={row.values} /><p className="text-xs text-muted-foreground">Recorded by {row.recorded_by_display_name || 'Earlier author unavailable'} · Revision {row.revision}</p><div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant="outline" onClick={() => setHistory(row)}>History</Button>{canWrite && row.current && <><Button type="button" size="sm" variant="outline" disabled={Boolean(selected)} onClick={() => setSelected({ open: true, action: 'correct', source: row })}>Correct</Button><Button type="button" size="sm" variant="ghost" disabled={Boolean(selected)} onClick={() => setSelected({ open: true, action: 'void', source: row })}>Void</Button></>}</div></li>)}</ul>}
      {rows.hasNextPage && <Button type="button" variant="outline" disabled={rows.isFetchingNextPage || rows.isError} onClick={() => rows.fetchNextPage()}>{rows.isFetchingNextPage ? 'Loading…' : 'Load more observations'}</Button>}
    </div><div className="grid min-w-0 content-start gap-3 border-t pt-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">{admissionId && (canCreate || create.write.unknown || create.write.saved || create.write.busy) ? <CreateObservation controller={create} canSubmit={create.write.unknown ? canRetry : canCreate} /> : <p className="rounded-xl border p-4 text-sm text-muted-foreground">{admissionId && !contextReady ? 'Confirming the selected admission and current entry access…' : 'New observations require an active selected admission and current nursing write access. Earlier observations remain available for review and authorized evidence correction.'}</p>}{admissionId && context.isError && <p role="alert">The selected admission could not be confirmed. <Button type="button" variant="outline" onClick={() => context.refetch()}>Check selected admission</Button></p>}{contextReady && !context.data.can_record_observation && <p className="text-sm text-muted-foreground">Selected admission status: {context.data.status.replaceAll('_', ' ')}. New entries are unavailable with the current admission or access state.</p>}{!canWrite && <p className="text-sm text-muted-foreground">{access.readonlyMessage || 'Current access allows review only.'}</p>}</div></div>
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-4 py-2 sm:px-5">{renderMobileContextDock?.()}{selected && !selected.open && <Button type="button" variant="outline" onClick={() => setSelected({ ...selected, open: true })}>Review pending change</Button>}<Button type="button" variant="outline" disabled={create.write.busy} onClick={close}>Close fluid balance</Button></div>
  </DialogContent></Dialog>{selected && <FluidChangeDialog selected={selected} open={open && selected.open} onDenied={onDenied} onClose={({ preserve }) => setSelected(preserve ? { ...selected, open: false } : null)} />}{history && <FluidHistoryDialog source={history} open={open} onDenied={onDenied} onClose={() => setHistory(null)} />}</>;
}
function AuthorizedPanel(props) { const [denied, setDenied] = useState(false); const onDenied = useCallback(() => setDenied(true), []); return denied ? <FluidUnavailable open={props.open} onClose={props.onClose} onRetry={() => setDenied(false)} /> : <Workspace {...props} onDenied={onDenied} />; }
export function FluidPanel(props) { const access = useFluidAccess(props.clinicalPermissions); const patientId = props.patient?.local_data?.id || props.patient?.id; if (!access.canRead || !patientId) return <FluidUnavailable open={props.open} onClose={props.onClose} />; return <AuthorizedPanel key={JSON.stringify([access.scope, patientId, props.admission?.id, props.patientHistory])} {...props} access={access} />; }
