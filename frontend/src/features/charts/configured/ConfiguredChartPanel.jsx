import { useEffect, useId, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { useAuth } from '@/lib/auth';
import { userHasCapability } from '@/shared/lib/access';
import { useWardBoardContext } from '@/features/ward-board/hooks';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { getV2ClientScopeKey } from '@/lib/api/v2/client';
import { chartDiscontinuationReasonStatus } from '@/lib/api/v2/configuredChartCommandWriteScope';
import { SCALAR_VITAL_LABELS, formatVitalUnit } from '@/features/patients/chronicle/scalarVitals';
import { useWorkspaceDialogFocus } from '@/features/patients/components/workspaceDialogFocus';
import { chartApi, configuredChartKeys, useConfiguredChartScope } from './api';
import { ChartCommandRecovery } from './ChartCommandRecovery';
import { DiscontinuationReason } from './DiscontinuationReason';
import { useFluidAccess } from '@/features/nursing/fluid/useFluidAccess';
import { fluidApi } from '@/features/nursing/fluid/api';
import { fluidDayScope } from '@/features/nursing/fluid/hooks';
import { useFluidBalanceDay } from '@/features/nursing/hooks/useFluidBalanceDay';
import { dueState, frequency, monitoringChoices, readingsFor } from './monitoring';
import MonitoringPlan from './MonitoringPlan';
import LinkedObservations, { TrendLine } from './LinkedObservations';
import { ObservationForm } from './ObservationForm';
import { formatChartValue, trendFields } from './model';

const nextCursor = page => page.page.has_next ? page.page.next_cursor || undefined : undefined;
const rows = query => query.isSuccess ? query.data.pages.flatMap(page => page.data) : [];
const time = value => new Date(value).toLocaleString();
const transitionChoices = { active: ['paused', 'completed', 'discontinued'], paused: ['active', 'completed', 'discontinued'] };
const actions = { paused: 'Pause', active: 'Resume', completed: 'Complete', discontinued: 'Discontinue' };

function ErrorNotice({ message }) { return message ? <Alert variant="destructive"><AlertDescription>{message}</AlertDescription></Alert> : null; }

function pageButton(query) {
  return query.hasNextPage && <Button type="button" variant="outline" disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>Load more</Button>;
}

function ObservationHistory({ chart, patientId, scope, onReadDenied }) {
  const query = useInfiniteQuery({
    queryKey: configuredChartKeys(scope, 'patient', patientId, chart.id, 'observations'),
    queryFn: ({ signal, pageParam }) => chartApi.observations(patientId, chart.id, { limit: 20, cursor: pageParam }, signal, onReadDenied),
    initialPageParam: undefined, getNextPageParam: nextCursor, retry: false,
  });
  const entries = rows(query).filter(row => row.assignment_id === chart.id);
  if (query.isError) return <ErrorNotice message="Observation history could not be loaded." />;
  if (query.isPending) return <p role="status">Loading observations…</p>;
  if (!entries.length) return <p>No observations recorded.</p>;
  return <div className="space-y-2">
    <Table size="sm" className="min-w-0! table-fixed" aria-label="Chart observations">
      <TableHeader><TableColumn isRowHeader>Observed at</TableColumn><TableColumn>Measurements</TableColumn></TableHeader>
      <TableBody>{entries.map(entry => <TableRow key={entry.id} id={entry.id}>
        <TableCell>{time(entry.measured_at)}{entry.critical_fields.length > 0 && <p className="text-destructive">Critical values</p>}</TableCell>
        <TableCell><dl className="space-y-1 whitespace-normal">{chart.template.schema.fields.filter(field => entry.values[field.key]).map(field => <div key={field.key} className="flex flex-wrap gap-1"><dt className="text-muted-foreground">{field.label}</dt><dd className={entry.critical_fields.includes(field.key) ? 'font-medium text-destructive' : undefined}>{formatChartValue(entry.values[field.key], field.rule)}</dd></div>)}</dl></TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {pageButton(query)}
  </div>;
}

function TrendReview({ chart, patientId, scope, onReadDenied }) {
  const fields = trendFields(chart.template.schema.fields);
  const [choice, setChoice] = useState('');
  const [window, setWindow] = useState(null);
  const field = fields[Number(choice)];
  const query = useInfiniteQuery({
    queryKey: configuredChartKeys(scope, 'patient', patientId, chart.id, 'trend', choice, window),
    queryFn: ({ signal, pageParam }) => chartApi.trend(patientId, chart.id, { ...window, field: field.key, component: field.component, limit: 40, cursor: pageParam }, signal, onReadDenied),
    enabled: Boolean(field && window && choice !== ''), initialPageParam: undefined, getNextPageParam: nextCursor, retry: false,
  });
  if (!fields.length) return null;
  const points = rows(query);
  return <section className="space-y-2">
    <label className="grid gap-1 text-sm">Trend for the last seven days
      <select className="h-9 min-w-0 rounded-md border border-input bg-background px-2" value={choice} onChange={event => {
        setChoice(event.target.value);
        const before = new Date();
        setWindow({ before: before.toISOString(), start: new Date(before.getTime() - 7 * 86_400_000).toISOString() });
      }}><option value="">Choose a measurement</option>{fields.map((field, index) => <option key={`${field.key}:${field.component || ''}`} value={index}>{field.label}</option>)}</select>
    </label>
    {query.isError && <ErrorNotice message="The trend could not be loaded." />}
    {choice !== '' && query.isPending && <p role="status">Loading trend…</p>}
    {choice !== '' && query.isSuccess && (points.length ? <><TrendLine entries={points} /><Table className="min-w-0! table-fixed" aria-label="Observation trend" size="sm"><TableHeader><TableColumn isRowHeader>Observed at</TableColumn><TableColumn>Value</TableColumn></TableHeader><TableBody>{points.map(point => <TableRow key={point.id} id={point.id}><TableCell>{time(point.measured_at)}</TableCell><TableCell>{point.value}{point.unit ? ` ${point.unit}` : ''}</TableCell></TableRow>)}</TableBody></Table>{pageButton(query)}</> : <p>No values in this range.</p>)}
  </section>;
}

function AssignmentTransition({ chart, available, busy, run }) {
  const [review, setReview] = useState(null);
  const reasonFieldId = useId();
  const choices = transitionChoices[chart.status];
  if (!available) return null;
  if (!review?.request && !choices?.includes(review?.status)) {
    return choices && <div className="flex flex-wrap gap-2">
      {choices.map(status => <Button key={status} size="sm" type="button" variant="outline" disabled={busy} onClick={() => setReview({ status, reason: '' })}>{actions[status]}</Button>)}
    </div>;
  }

  const { status, reason, request } = review;
  const isDiscontinuation = status === 'discontinued';
  const reasonStatus = isDiscontinuation ? chartDiscontinuationReasonStatus(reason) : 'omitted';
  const invalid = reasonStatus === 'invalid';
  async function confirm() {
    if (busy || invalid) return;
    const command = request || {
      client_request_id: crypto.randomUUID(), expected_version: chart.version, status,
      ...(reasonStatus === 'valid' && { discontinuation_reason: reason }),
    };
    setReview({ ...review, request: command });
    if (await run('change', command) !== 'unconfirmed') setReview(null);
  }

  return <div className="space-y-2">
    <p className="text-sm">{actions[status]} this chart?</p>
    {isDiscontinuation && <div className="space-y-1 text-sm">
      <label htmlFor={reasonFieldId}>Discontinuation reason (optional)</label>
      <Textarea id={reasonFieldId} value={reason} readOnly={busy || Boolean(request)}
        aria-invalid={invalid || undefined} aria-describedby={invalid ? `${reasonFieldId}-error` : undefined}
        onChange={event => {
          if (!busy && !request) setReview({ ...review, reason: event.target.value });
        }} />
      {invalid && <p id={`${reasonFieldId}-error`} className="text-destructive">Enter a valid reason of up to 1,000 characters.</p>}
    </div>}
    <Button type="button" disabled={busy || invalid} onClick={confirm}>{request ? 'Retry unchanged change' : `${actions[status]} chart`}</Button>{' '}
    {!request && <Button type="button" variant="outline" disabled={busy} onClick={() => setReview(null)}>Cancel</Button>}
  </div>;
}

function AssignmentReview({ chart, patientId, scope, busy, canRead, canWrite, run, onReadDenied }) {
  const [observation, setObservation] = useState(null);
  const [formVersion, setFormVersion] = useState(0);
  async function save(input) {
    if (!canWrite) return;
    setObservation(input);
    const outcome = await run('record', input);
    if (outcome !== 'unconfirmed') setObservation(null);
    if (outcome === 'saved') setFormVersion(version => version + 1);
  }
  return <div className="space-y-4 border-t pt-4">
    <h3 className="font-medium">{chart.template.schema.title}</h3>
    <p className="text-sm capitalize text-muted-foreground">{chart.status}</p>
    {canRead && <DiscontinuationReason assignment={chart} />}
    {canWrite && chart.status === 'active' && <ObservationForm key={formVersion} assignment={chart} busy={busy} frozen={Boolean(observation)} onSubmit={save} onRetry={() => save(observation)} />}
    <AssignmentTransition chart={chart} available={canWrite && !observation} busy={busy} run={run} />
    <ObservationHistory onReadDenied={onReadDenied} chart={chart} patientId={patientId} scope={scope} />
    <TrendReview onReadDenied={onReadDenied} chart={chart} patientId={patientId} scope={scope} />
  </div>;
}

function ChartPanelBody({ scope, open, onClose, patientId, patientName, patientCode, encounterId, admissionId, allHistory, canManage, workspaceReturnFocus, workspaceFocusCycle, onReadDenied, monitoring }) {
  const network = useReadOnlyMode({ optional: true });
  const fluidAccess = useFluidAccess(monitoring?.clinicalPermissions);
  const focus = useWorkspaceDialogFocus(workspaceReturnFocus, open, workspaceFocusCycle);
  const [audience, setAudience] = useState(allHistory ? 'all' : admissionId ? 'admission' : encounterId ? 'encounter' : 'patient');
  const [selected, setSelected] = useState(null);
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, [open]);
  const listParams = audience === 'all' ? { all_history: true } : audience === 'encounter' ? { encounter_id: encounterId } : audience === 'admission' ? { admission_id: admissionId } : {};
  const qc = useQueryClient();
  const prefix = configuredChartKeys(scope, 'patient', patientId);
  const canRead = Boolean(scope && patientId && open);
  const denied = Boolean(monitoring?.access?.denied);
  const current = !monitoring || (monitoring.current && audience === (admissionId ? 'admission' : 'encounter'));
  const writable = current && network?.canWrite() === true;
  const canWrite = writable && canManage;
  const list = useInfiniteQuery({
    queryKey: [...prefix, 'list', audience, encounterId, admissionId],
    queryFn: ({ signal, pageParam }) => chartApi.assignments(patientId, { ...listParams, limit: 20, cursor: pageParam }, signal, onReadDenied),
    enabled: canRead && !denied, initialPageParam: undefined, getNextPageParam: nextCursor, retry: false,
  });
  const scalar = useInfiniteQuery({
    queryKey: [...prefix, 'readings', encounterId, audience],
    queryFn: ({ signal, pageParam }) => chartApi.readings(patientId, { limit: 50, cursor: pageParam }, signal, () => monitoring.access?.setDenied('all')),
    enabled: Boolean(canRead && monitoring && encounterId && ['encounter', 'admission'].includes(audience)),
    initialPageParam: undefined, getNextPageParam: nextCursor, retry: false,
  });
  const entries = readingsFor(scalar.isSuccess ? scalar.data.pages : [], patientId, encounterId);
  const catalog = monitoringChoices(audience, monitoring?.ward);
  const byTemplate = new Map(catalog.map(item => [item.id, item]));
  const latest = new Map();
  for (const entry of entries) {
    if (!latest.has(entry.entry_type)) latest.set(entry.entry_type, entry);
  }
  function latestReading(item) {
    return item?.types?.map(type => latest.get(type)).filter(Boolean)
      .sort((a, b) => Date.parse(b.measured_at) - Date.parse(a.measured_at))[0];
  }
  const assigned = !denied && canRead ? rows(list) : [];
  const nurse = monitoring?.nurse === true;
  const plans = assigned.map(row => {
    const item = row.interval_minutes != null && audience !== 'all' ? byTemplate.get(row.template_id) : null;
    const last = latestReading(item);
    const timing = item?.code === 6 && row.status === 'active' ? { label: frequency(row.interval_minutes), due: false }
      : item?.types && row.status === 'active' && !last && (!scalar.isSuccess || scalar.hasNextPage)
        ? { label: 'Check history', due: false } : dueState(row, last?.measured_at ?? row.last_measured_at, now);
    return { ...row, item, timing, last };
  }).sort((a,b) => (nurse && Number(b.timing.due) - Number(a.timing.due)) || Number(b.status === 'active') - Number(a.status === 'active'));
  const openPlans = new Set(plans.filter(row => row.status === 'active' || row.status === 'paused').map(row => row.template_id));
  const available = catalog.filter(item => !openPlans.has(item.id) && (item.code !== 6 || fluidAccess.canRead));
  const linked = monitoring && audience !== 'patient' && audience !== 'all' ? available.filter(c => c.types && (c.code === 6 || encounterId)) : [];
  // Set the initial selection once. A new result or a due-time change must never switch a draft.
  const ready = monitoring && (denied || !list.isPending) && (!scalar.isEnabled || !scalar.isPending);
  const first = plans.find(p => p.status === 'active') ?? linked.find(latestReading) ?? linked[0] ?? plans[0];
  if (ready && !selected && first) setSelected(first.id);
  const chosen = selected;
  const plan = plans.find(row => row.id === chosen);
  const source = plan?.item?.types ? plan.item : linked.find(item => item.id === chosen);
  const sourceTypes = new Set(source?.types);
  const detail = useQuery({
    queryKey: [...prefix, chosen, 'detail'],
    queryFn: ({ signal }) => chartApi.assignment(patientId, chosen, signal, onReadDenied),
    enabled: Boolean(canRead && plan), retry: false,
  });
  const day = useFluidBalanceDay({ utc: true, enabled: open && source?.code === 6 });
  const fluid = useQuery({
    queryKey: [...prefix, 'fluid-summary', fluidAccess.scope, admissionId, day],
    enabled: Boolean(canRead && fluidAccess.canRead && source?.code === 6 && admissionId), retry: false,
    queryFn: ({ signal }) => fluidApi.summary(fluidDayScope(patientId, admissionId, day), { signal, onReadDenied: () => monitoring.access?.setDenied('all') }),
  });
  const inFlight = useRef(false);
  const mutation = useMutation({ retry: false, mutationFn: ({ action, input, assignmentId }) => {
    if (!canWrite || scope !== getV2ClientScopeKey()) throw new Error('Current chart write access is required.');
    if (action === 'round') return chartApi.recordRound(patientId, input);
    if (action === 'record') return chartApi.record(patientId, assignmentId, input);
    if (action === 'change') return chartApi.change(patientId, assignmentId, input);
    return chartApi.assign(patientId, input);
  }, onSuccess: () => qc.invalidateQueries({ queryKey: prefix }) });
  async function run(action, input) {
    if (inFlight.current) return 'unconfirmed';
    inFlight.current = true;
    setError('');
    setNotice('');
    try {
      const result = await mutation.mutateAsync({ action, input, assignmentId: chosen });
      if (action === 'assign') setSelected(result.id);
      if (action === 'round') monitoring.onSaved?.();
      setNotice(action === 'assign' ? 'Monitoring started.' : action === 'change' ? 'Monitoring updated.' : 'Observation saved.');
      return 'saved';
    } catch (failure) {
      const code = failure.data?.error?.code ?? failure.code;
      const unconfirmed = code?.endsWith?.('_unconfirmed');
      setError(unconfirmed ? 'Save unconfirmed. Review the latest records before trying again.' : failure.status === 409 ? 'The chart may have changed. Refresh and check its history.' : failure.message || 'Chart change could not be confirmed.');
      return failure.status >= 400 && failure.status < 500 && !unconfirmed ? 'refused' : 'unconfirmed';
    } finally {
      inFlight.current = false;
    }
  }
  const busy = mutation.isPending;
  const chart = plan && detail.isSuccess && detail.data.id === chosen ? detail.data : null;
  function select(id) { setEditing(null); setError(''); setNotice(''); setSelected(id); }
  return <Dialog split={canRead} open={open} onOpenChange={next => { if (!next && !busy) onClose?.(); }}>
    <DialogContent ref={focus.ref} onCloseAutoFocus={focus.onCloseAutoFocus} className="@container min-w-0 gap-0 overflow-hidden p-0 [overflow-wrap:anywhere]" onEscapeKeyDown={event => { if (busy) event.preventDefault(); }}>
      <DialogHeader className="shrink-0 border-b px-4 py-3 pr-12 text-left">
        <DialogTitle>Monitoring charts</DialogTitle>
        <DialogDescription>{canRead && patientName ? <>{patientName} {patientCode && <span className="ml-1 font-mono text-xs">MRN {patientCode}</span>}</> : 'Review or record observations.'}</DialogDescription>
      </DialogHeader>
      {canRead && <div className="grid min-h-0 min-w-0 content-start gap-3 overflow-y-auto overscroll-contain p-4">
        {canWrite && <ChartCommandRecovery patientId={patientId} scope={scope} />}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <select aria-label="Chart scope" className="h-9 max-w-full rounded-md border border-input bg-background px-2 text-sm" value={audience} disabled={busy} onChange={event => { select(null); setAudience(event.target.value); }}>
            <option value="patient">Patient</option>{encounterId && <option value="encounter">Selected visit</option>}{admissionId && <option value="admission">Selected admission</option>}<option value="all">All chart history</option>
          </select>
          {canWrite && !denied && list.isSuccess && editing !== 'new' && available.length > 0 && <Button size="sm" disabled={busy} onClick={() => setEditing('new')}>Start monitoring</Button>}
        </div>
        {notice && <p role="status" className="text-sm text-primary">{notice}</p>}
        {denied && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
          Monitoring plans require a patient assignment and clinical access.
          <Button variant="outline" size="sm" onClick={() => monitoring.access.setDenied(false)}>Try again</Button>
        </div>}
        <ErrorNotice message={error || (!denied && list.isError ? 'Patient chart assignments could not be loaded.' : plan && detail.isError ? 'The selected chart could not be loaded.' : scalar.isError ? 'Chronicle observations could not be loaded.' : '')} />
        {!denied && list.isPending && <p role="status">Loading monitoring plans…</p>}
        {editing === 'new' && canWrite && !denied && <MonitoringPlan choices={available} run={run} busy={busy} context={listParams} onCancel={() => setEditing(null)} />}
        <div className="grid min-w-0 items-start gap-4 @[36rem]:grid-cols-[minmax(12rem,2fr)_minmax(0,3fr)]">
          <div className="grid min-w-0 gap-2">
            {!denied && list.isSuccess && <>
              <h3 className="text-sm font-semibold">{plans.length ? (nurse ? 'Monitoring due first' : 'Monitoring plans') : linked.length ? 'No active plans' : 'Monitoring plans'}</h3>
              {plans.length === 0 && !linked.length && <p className="text-sm text-muted-foreground">No charts assigned in this scope.</p>}
              <div className="divide-y">{plans.map(row => <button type="button" className="flex w-full flex-wrap items-center justify-between gap-1 rounded-md px-2 py-2 text-left text-sm hover:bg-muted aria-pressed:bg-accent" key={row.id} aria-label={row.title} aria-pressed={row.id === chosen} disabled={busy} onClick={() => select(row.id)}>
                <span className="font-medium">{row.title}{row.last && <span className="block font-mono text-xs text-muted-foreground">{row.last.value} {row.last.unit}</span>}</span>
                <span className={row.timing.due ? 'font-medium text-primary' : 'text-xs capitalize text-muted-foreground'}>{row.timing.label}</span>
              </button>)}</div>{!denied && pageButton(list)}
            </>}
            {linked.length > 0 && <>
              <h3 className="text-sm font-semibold">From the Chronicle</h3>
              <div className="grid gap-1 grid-cols-2 @[36rem]:grid-cols-1">{linked.map(item => {
                const reading = latestReading(item);
                return <Button key={item.id} size="sm" className="h-auto min-h-9 flex-wrap justify-between gap-1 px-2 text-left whitespace-normal" variant={chosen === item.id ? 'default' : 'outline'} disabled={busy} aria-pressed={chosen === item.id} aria-label={item.title} onClick={() => select(item.id)}>
                  {item.title}
                  {reading && <span className="font-mono text-xs">{item.code === 1 || item.code === 4 ? SCALAR_VITAL_LABELS.get(reading.entry_type) + ' ' : ''}{reading.value} {formatVitalUnit(reading.unit)}</span>}
                </Button>;
              })}</div>
            </>}
          </div>
          <div className="grid min-w-0 gap-3">
            {plan && detail.isPending && <p role="status">Loading chart…</p>}
            {source && <><h3 className="font-semibold">{source.title}</h3>
              {source.code === 6 && !fluidAccess.canRead
                ? <p className="text-sm text-muted-foreground">Fluid totals require nursing access.</p>
                : <LinkedObservations key={source.id} item={source} entries={entries.filter(row => sourceTypes.has(row.entry_type))} monitoring={monitoring}
                canWrite={canWrite && (!plan || plan.status === 'active')} current={current}
                wardEntry={writable && admissionId && (!plan || plan.status === 'active') ? monitoring?.onVitals : null} busy={busy} encounterId={encounterId} run={run} nurse={nurse} fluid={fluid} />}
              {source.code !== 6 && pageButton(scalar)}</>}
            {chart && <>
              {chart.interval_minutes != null && <div className="flex flex-wrap items-center gap-2 text-sm">
                <span>{frequency(chart.interval_minutes)}</span>
                {canWrite && chart.status === 'active' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing('frequency')}>Change frequency</Button>}
              </div>}
              {editing === 'frequency' && canWrite && <MonitoringPlan key={chart.id} chart={chart} run={run} busy={busy} onCancel={() => setEditing(null)} />}
              {plan?.item && [9, 11].includes(plan.item.code) && admissionId && current && fluidAccess.canWrite && monitoring?.onFluids &&
                <Button variant="outline" disabled={busy} onClick={monitoring.onFluids}>Record volumes in fluid balance</Button>}
              {chart.interval_minutes != null && !source && !chart.template.schema.fields.length &&
                <p className="text-sm">Open the original {chart.admission_id ? 'admission' : 'visit'} to review linked readings.</p>}
              {source || (chart.interval_minutes != null && !chart.template.schema.fields.length) ? <AssignmentTransition chart={chart} available={canWrite} busy={busy} run={run} />
                : <AssignmentReview key={chart.id} chart={chart} patientId={patientId} scope={scope} canRead={network?.canRead === true} canWrite={canWrite} busy={busy} run={run} onReadDenied={onReadDenied} />}
            </>}
          </div>
        </div>
      </div>}
    </DialogContent>
  </Dialog>;
}

// Documentation permission is shared by clinical authors. Use only the
// selected ward's assignment for presentation, never to authorise a write.
function WardMonitoring({ monitoring, ...props }) {
  const { user } = useAuth();
  const context = useWardBoardContext({
    enabled: Boolean(props.open && props.scope && userHasCapability(user, 'ward.view')),
    retry: false,
  });
  const ward = context.data?.assigned_wards?.find(item => item.ward_id === monitoring.wardId);
  const nurse = ward ? ward.role_category === 'nursing' : monitoring.nurse;
  return <ChartPanelBody {...props} monitoring={{ ...monitoring, nurse, ward: ward?.ward_name || monitoring.ward }} />;
}

export default function ConfiguredChartPanel(props) {
  const scope = useConfiguredChartScope();
  const key = `${scope}:${props.patientId}:${props.encounterId}:${props.admissionId}:${props.allHistory}`;
  return props.monitoring?.wardId
    ? <WardMonitoring key={key} scope={scope} {...props} />
    : <ChartPanelBody key={key} scope={scope} {...props} />;
}
