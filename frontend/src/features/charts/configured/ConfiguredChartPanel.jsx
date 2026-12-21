import { useId, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { getV2ClientScopeKey } from '@/lib/api/v2/client';
import { chartDiscontinuationReasonStatus } from '@/lib/api/v2/configuredChartCommandWriteScope';
import { useWorkspaceDialogFocus } from '@/features/patients/components/workspaceDialogFocus';
import { chartApi, configuredChartKeys, useConfiguredChartScope } from './api';
import { ChartCommandRecovery } from './ChartCommandRecovery';
import { DiscontinuationReason } from './DiscontinuationReason';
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

function ObservationHistory({ chart, patientId, scope }) {
  const query = useInfiniteQuery({
    queryKey: configuredChartKeys(scope, 'patient', patientId, chart.id, 'observations'),
    queryFn: ({ signal, pageParam }) => chartApi.observations(patientId, chart.id, { limit: 20, cursor: pageParam }, signal),
    initialPageParam: undefined, getNextPageParam: nextCursor, retry: false,
  });
  const entries = rows(query).filter(row => row.assignment_id === chart.id);
  if (query.isError) return <ErrorNotice message="Observation history could not be loaded." />;
  if (query.isPending) return <p role="status">Loading observations…</p>;
  if (!entries.length) return <p>No observations recorded.</p>;
  return <div className="space-y-2">
    <Table aria-label="Chart observations">
      <TableHeader><TableColumn isRowHeader>Observed at</TableColumn><TableColumn>Measurements</TableColumn></TableHeader>
      <TableBody>{entries.map(entry => <TableRow key={entry.id} id={entry.id}>
        <TableCell>{time(entry.measured_at)}{entry.critical_fields.length > 0 && <p className="text-destructive">Critical values</p>}</TableCell>
        <TableCell><dl className="space-y-1 whitespace-normal">{chart.template.schema.fields.filter(field => entry.values[field.key]).map(field => <div key={field.key} className="flex flex-wrap gap-1"><dt className="text-muted-foreground">{field.label}</dt><dd className={entry.critical_fields.includes(field.key) ? 'font-medium text-destructive' : undefined}>{formatChartValue(entry.values[field.key], field.rule)}</dd></div>)}</dl></TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {pageButton(query)}
  </div>;
}

function TrendReview({ chart, patientId, scope }) {
  const fields = trendFields(chart.template.schema.fields);
  const [choice, setChoice] = useState('');
  const [window, setWindow] = useState(null);
  const field = fields[Number(choice)];
  const query = useInfiniteQuery({
    queryKey: configuredChartKeys(scope, 'patient', patientId, chart.id, 'trend', choice, window),
    queryFn: ({ signal, pageParam }) => chartApi.trend(patientId, chart.id, { ...window, field: field.key, component: field.component, limit: 40, cursor: pageParam }, signal),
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
    {choice !== '' && query.isSuccess && (points.length ? <><Table aria-label="Observation trend" size="sm"><TableHeader><TableColumn isRowHeader>Observed at</TableColumn><TableColumn>Value</TableColumn></TableHeader><TableBody>{points.map(point => <TableRow key={point.id} id={point.id}><TableCell>{time(point.measured_at)}</TableCell><TableCell>{point.value}{point.unit ? ` ${point.unit}` : ''}</TableCell></TableRow>)}</TableBody></Table>{pageButton(query)}</> : <p>No values in this range.</p>)}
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

function AssignmentReview({ chart, patientId, scope, busy, canRead, canWrite, run }) {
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
    <h3 className="font-medium">{chart.template.schema.title} · Version {chart.template.version}</h3>
    <p className="text-sm capitalize text-muted-foreground">{chart.status}</p>
    {canRead && <DiscontinuationReason assignment={chart} />}
    {canWrite && chart.status === 'active' && <ObservationForm key={formVersion} assignment={chart} busy={busy} frozen={Boolean(observation)} onSubmit={save} onRetry={() => save(observation)} />}
    <AssignmentTransition chart={chart} available={canWrite && !observation} busy={busy} run={run} />
    <ObservationHistory chart={chart} patientId={patientId} scope={scope} />
    <TrendReview chart={chart} patientId={patientId} scope={scope} />
  </div>;
}

function ChartTemplatePicker({ scope, availableScope, onAssign, busy }) {
  const [selected, setSelected] = useState('');
  const [request, setRequest] = useState(null);
  const query = useInfiniteQuery({
    queryKey: configuredChartKeys(scope, 'templates'), initialPageParam: undefined, retry: false,
    queryFn: ({ signal, pageParam }) => chartApi.templates({ limit: 25, cursor: pageParam }, signal),
    getNextPageParam: nextCursor,
  });
  const choices = rows(query).filter(template => template.active && template.scope === availableScope);
  const template = choices.find(template => template.id === selected);
  if (query.isError) return <ErrorNotice message="Chart templates could not be loaded." />;
  if (query.isPending) return <p role="status">Loading chart templates…</p>;
  return <form className="flex flex-wrap items-end gap-2" onSubmit={async event => {
    event.preventDefault();
    if (!template && !request) return;
    const command = request || { client_request_id: crypto.randomUUID(), template_id: template.id, template_version: template.version };
    setRequest(command);
    if (await onAssign(command) !== 'unconfirmed') setRequest(null);
  }}>
    <label className="grid min-w-0 flex-[1_1_14rem] gap-1 text-sm">Assign chart template<select className="h-10 min-w-0 rounded-md border border-input bg-background px-2" value={selected} disabled={busy || Boolean(request) || !choices.length} onChange={event => setSelected(event.target.value)}><option value="">{choices.length ? 'Choose template' : 'No matching templates on this page'}</option>{choices.map(row => <option key={row.id} value={row.id}>{row.title} · Version {row.version}</option>)}</select></label>
    <Button type="submit" disabled={busy || (!template && !request)}>{request ? 'Retry unchanged assignment' : 'Assign chart'}</Button>
    {pageButton(query)}
  </form>;
}

function ChartPanelBody({ scope, open, onClose, patientId, patientName, patientCode, encounterId, admissionId, allHistory, canManage, workspaceReturnFocus, workspaceFocusCycle }) {
  const network = useReadOnlyMode({ optional: true });
  const focus = useWorkspaceDialogFocus(workspaceReturnFocus, open, workspaceFocusCycle);
  const canWrite = canManage && network?.canWrite() === true;
  const [audience, setAudience] = useState(allHistory ? 'all' : encounterId ? 'encounter' : admissionId ? 'admission' : 'patient');
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState('');
  const listParams = audience === 'all' ? { all_history: true } : audience === 'encounter' ? { encounter_id: encounterId } : audience === 'admission' ? { admission_id: admissionId } : {};
  const qc = useQueryClient();
  const prefix = configuredChartKeys(scope, 'patient', patientId);
  const canRead = Boolean(scope && patientId && open);
  const list = useInfiniteQuery({
    queryKey: [...prefix, 'list', audience, encounterId, admissionId],
    queryFn: ({ signal, pageParam }) => chartApi.assignments(patientId, { ...listParams, limit: 20, cursor: pageParam }, signal),
    enabled: canRead, initialPageParam: undefined, getNextPageParam: nextCursor, retry: false,
  });
  const detail = useQuery({ queryKey: [...prefix, selected, 'detail'], queryFn: ({ signal }) => chartApi.assignment(patientId, selected, signal), enabled: canRead && list.isSuccess && rows(list).some(row => row.id === selected), retry: false });
  const inFlight = useRef(false);
  const mutation = useMutation({ retry: false, mutationFn: ({ action, input, assignmentId }) => {
    if (!canWrite || scope !== getV2ClientScopeKey()) throw new Error('Current chart write access is required.');
    if (action === 'record') return chartApi.record(patientId, assignmentId, input);
    if (action === 'change') return chartApi.change(patientId, assignmentId, input);
    return chartApi.assign(patientId, input);
  }, onSuccess: () => qc.invalidateQueries({ queryKey: prefix }) });
  async function run(action, input) {
    if (inFlight.current) return 'unconfirmed';
    inFlight.current = true;
    setError('');
    try {
      const result = await mutation.mutateAsync({ action, input, assignmentId: selected });
      if (action === 'assign') setSelected(result.id);
      return 'saved';
    } catch (failure) {
      setError(failure.message || 'Chart change could not be confirmed.');
      return failure.status >= 400 && failure.status < 500 && failure.data?.error?.code !== 'configured_chart_unconfirmed' ? 'refused' : 'unconfirmed';
    } finally {
      inFlight.current = false;
    }
  }
  const busy = mutation.isPending;
  const chart = list.isSuccess && detail.isSuccess && rows(list).some(row => row.id === selected) ? detail.data : null;
  return <Dialog open={open} onOpenChange={next => { if (!next && !busy) onClose?.(); }}>
    <DialogContent ref={focus.ref} onCloseAutoFocus={focus.onCloseAutoFocus} className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] min-w-0 overflow-y-auto [overflow-wrap:anywhere] sm:max-w-3xl" onEscapeKeyDown={event => { if (busy) event.preventDefault(); }} onInteractOutside={event => { if (busy) event.preventDefault(); }}>
      <DialogHeader className="pr-6 text-left">
        <DialogTitle>Monitoring charts</DialogTitle>
        <DialogDescription>
          {canRead && patientName ? <>
            <span className="font-medium text-foreground">{patientName}</span>
            {patientCode && <span className="ml-2 font-mono text-xs">MRN {patientCode}</span>}
          </> : 'Review or record observations on an assigned chart.'}
        </DialogDescription>
      </DialogHeader>
      {canRead && canWrite && <ChartCommandRecovery patientId={patientId} scope={scope} />}
      <label className="grid gap-1 text-sm">Chart scope<select className="h-9 min-w-0 rounded-md border border-input bg-background px-2" value={audience} disabled={busy} onChange={event => { setSelected(null); setError(''); setAudience(event.target.value); }}><option value="patient">Patient</option>{encounterId && <option value="encounter">Selected visit</option>}{admissionId && <option value="admission">Selected admission</option>}<option value="all">All chart history</option></select></label>
      <ErrorNotice message={error || (list.isError ? 'Patient chart assignments could not be loaded.' : detail.isError ? 'The selected chart could not be loaded.' : '')} />
      {list.isPending && !list.isError && <p role="status">Loading chart assignments…</p>}
      {list.isSuccess && <><div className="flex flex-wrap gap-2">{rows(list).map(row => <Button key={row.id} type="button" className="h-auto max-w-full whitespace-normal py-2" aria-pressed={selected === row.id} variant={selected === row.id ? 'default' : 'outline'} disabled={busy} onClick={() => { setError(''); setSelected(row.id); }}>{row.title}</Button>)}{rows(list).length === 0 && <p className="text-sm text-muted-foreground">No charts assigned in this scope.</p>}</div>{pageButton(list)}</>}
      {canWrite && list.isSuccess && audience !== 'all' && <ChartTemplatePicker key={audience} scope={scope} availableScope={audience} busy={busy} onAssign={input => run('assign', { ...input, encounter_id: listParams.encounter_id, admission_id: listParams.admission_id })} />}
      {chart && <AssignmentReview key={chart.id} chart={chart} patientId={patientId} scope={scope} canRead={network?.canRead === true} canWrite={canWrite} busy={busy} run={run} />}
    </DialogContent>
  </Dialog>;
}

export default function ConfiguredChartPanel(props) {
  const scope = useConfiguredChartScope();
  return <ChartPanelBody key={`${scope}:${props.patientId}:${props.encounterId}:${props.admissionId}:${props.allHistory}`} scope={scope} {...props} />;
}
