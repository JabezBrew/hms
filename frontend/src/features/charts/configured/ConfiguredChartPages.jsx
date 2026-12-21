import { useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { getV2ClientScopeKey } from '@/lib/api/v2/client';
import { useAuth } from '@/lib/auth';
import { userHasCapability } from '@/shared/lib/access';
import { chartApi, configuredChartKeys, useConfiguredChartScope } from './api';
import { chartPresets } from './presets';
import { ChartPublicationRecovery } from './ChartPublicationRecovery';

const selectStyle = 'h-9 w-full min-w-0 rounded-[10px] border border-input bg-card px-3 text-sm shadow-[var(--shadow-control)] focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30';
const scopeNames = { patient: 'Patient', encounter: 'Visit', admission: 'Admission' };
const newChart = { title: '', scope: 'patient', fields: [{ key: 'observation', label: 'Observation', required: true, rule: { kind: 'text', max_length: 200 } }] };

function useCanPublishChart() {
  const { user } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  return network?.canWrite() === true && userHasCapability(user, 'clinical_documentation.manage');
}

export function ConfiguredChartDirectory() {
  const scope = useConfiguredChartScope();
  const canPublish = useCanPublishChart();
  const query = useInfiniteQuery({
    queryKey: configuredChartKeys(scope, 'templates'), queryFn: ({ signal, pageParam }) => chartApi.templates({ cursor: pageParam, limit: 25 }, signal),
    enabled: Boolean(scope), initialPageParam: undefined, getNextPageParam: page => page.page.has_next ? page.page.next_cursor : undefined, retry: false,
  });
  const rows = query.isSuccess ? query.data.pages.flatMap(page => page.data) : [];
  return <PageShell>
    <PageHeader title="Chart templates" actions={canPublish ? <Button asChild><Link to="/charts/builder">New template</Link></Button> : null} />
    <div className="space-y-3 px-4 py-6 sm:px-6">
      {canPublish && <ChartPublicationRecovery key={scope} scope={scope} />}
      {query.isError && <PageState variant="error" title="Chart templates could not be loaded" action={() => query.refetch()} />}
      {query.isPending && <PageState variant="loading" title="Loading chart templates" />}
      {query.isSuccess && (!rows.length ? <PageState variant="empty" title="No chart templates" /> :
        <Table aria-label="Chart templates" className="min-w-0!">
          <TableHeader>
            <TableColumn isRowHeader>Template</TableColumn>
            <TableColumn>Scope</TableColumn>
            <TableColumn>Status</TableColumn>
          </TableHeader>
          <TableBody>
            {rows.map(row => <TableRow key={row.id} id={row.id}>
              <TableCell className="[overflow-wrap:anywhere]">
                {canPublish ? <Link className="font-semibold text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring" to={`/charts/builder/${row.id}`}>{row.title}</Link> : row.title}
                <p className="mt-0.5 text-xs font-normal text-muted-foreground">Version {row.version}</p>
              </TableCell>
              <TableCell>{scopeNames[row.scope] || row.scope}</TableCell>
              <TableCell><span className={row.active ? 'text-primary' : 'text-muted-foreground'}>{row.active ? 'Active' : 'Retired'}</span></TableCell>
            </TableRow>)}
          </TableBody>
        </Table>)}
      {query.hasNextPage && <Button type="button" variant="outline" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>Load more</Button>}
    </div>
  </PageShell>;
}

function ChartDefinitionEditor({ source, scope, canPublish }) {
  const [title, setTitle] = useState(source?.schema.title || newChart.title);
  const [chartScope, setChartScope] = useState(source?.schema.scope || newChart.scope);
  const [schema, setSchema] = useState(() => JSON.stringify(source?.schema.fields || newChart.fields, null, 2));
  const [active, setActive] = useState(source?.active ?? true);
  const [reviewFields, setReviewFields] = useState(null);
  const confirming = Boolean(reviewFields);
  const reviewPanel = useRef(null);
  const fieldEditor = useRef(null);
  const editingReview = useRef(false);
  useLayoutEffect(() => {
    if (confirming) reviewPanel.current?.focus();
    else if (editingReview.current) fieldEditor.current?.focus();
    editingReview.current = false;
  }, [confirming]);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  const navigate = useNavigate();
  const query = useQueryClient();
  const mutation = useMutation({ retry: false, mutationFn: ({ id, payload }) => {
    if (!canPublish || scope !== getV2ClientScopeKey()) throw new Error('Current template publication access is required.');
    return chartApi.publish(id, payload);
  }, onSuccess: () => query.invalidateQueries({ queryKey: configuredChartKeys(scope, 'templates') }) });

  async function publish(command) {
    if (!canPublish || mutation.isPending) return;
    setError('');
    setDraft(command);
    try {
      await mutation.mutateAsync(command);
      navigate('/charts/templates');
    } catch (failure) {
      setError(failure.message || 'The template version could not be confirmed.');
      if (failure.status >= 400 && failure.status < 500 && failure.data?.error?.code !== 'configured_chart_unconfirmed') {
        setDraft(null);
      }
    }
  }

  function review(event) {
    event.preventDefault();
    try {
      const fields = JSON.parse(schema);
      if (!Array.isArray(fields) || fields.length === 0) throw new Error();
      setError('');
      setReviewFields(fields);
    } catch {
      setError('Enter a valid JSON array of chart fields.');
      fieldEditor.current?.focus();
    }
  }

  function applyPreset(event) {
    if (!event.target.value) return;
    const preset = chartPresets[Number(event.target.value) - 1];
    setError('');
    setTitle(preset.title);
    setChartScope(preset.scope);
    setSchema(JSON.stringify(preset.fields, null, 2));
  }

  return <form className="@container max-w-5xl min-w-0 space-y-4 px-4 py-5 sm:px-6" onSubmit={review}>
    <fieldset className="min-w-0 space-y-4" disabled={!canPublish || confirming || Boolean(draft)}>
      <legend className="sr-only">Chart definition</legend>
      <div className="grid min-w-0 gap-4 @[34rem]:grid-cols-[minmax(0,1fr)_minmax(10rem,1fr)]">
        {!source && <label className="grid min-w-0 gap-1.5 text-sm font-medium">
          Starter template
          <select className={selectStyle} defaultValue="" onChange={applyPreset}>
            <option value="">Custom chart</option>
            {chartPresets.map((preset, index) => <option key={preset.title} value={index + 1}>{preset.title}</option>)}
          </select>
        </label>}
        <label className="grid min-w-0 gap-1.5 text-sm font-medium">
          Template name
          <Input required maxLength={100} value={title} onChange={event => setTitle(event.target.value)} />
        </label>
        <label className="grid min-w-0 gap-1.5 text-sm font-medium">
          Assignment scope
          <select className={selectStyle} value={chartScope} onChange={event => setChartScope(event.target.value)}>
            {Object.entries(scopeNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 self-end text-sm @[34rem]:h-9">
          <input className="size-4 shrink-0 accent-primary" type="checkbox" checked={active} onChange={event => setActive(event.target.checked)} />
          Available for new assignments
        </label>
      </div>
      <label className="grid min-w-0 gap-1.5 text-sm font-medium">
        Field definitions (JSON)
        <Textarea ref={fieldEditor} rows={12} maxLength={48_000} spellCheck={false}
          aria-invalid={Boolean(error && !confirming)} aria-describedby={error && !confirming ? 'chart-definition-error' : undefined}
          className="max-h-[45dvh] min-h-36 min-w-0 resize-y bg-muted/30 font-mono text-sm font-normal disabled:opacity-90"
          value={schema} onChange={event => { setSchema(event.target.value); setError(''); }} />
      </label>
      {!confirming && <Button type="submit">Review publication</Button>}
    </fieldset>
    {error && <Alert id="chart-definition-error" variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    {confirming && <section ref={reviewPanel} tabIndex={-1} className="space-y-3 rounded-xl border bg-card p-4 focus-visible:outline-2 focus-visible:outline-ring" aria-label="Review chart publication">
      <div className="space-y-1 text-sm">
        <h2 className="font-semibold [overflow-wrap:anywhere]">Publish version {(source?.version || 0) + 1} of {title}?</h2>
        <p>{scopeNames[chartScope]} · {reviewFields.length} {reviewFields.length === 1 ? 'field' : 'fields'} · {active ? 'Available for new assignments' : 'Retired for new assignments'}</p>
        <p className="text-muted-foreground">Existing assignments retain their published version.</p>
      </div>
      <div className="flex flex-wrap gap-2"><Button type="button" disabled={!canPublish || mutation.isPending} onClick={() => publish(draft || {
        id: source?.id || crypto.randomUUID(),
        payload: { client_request_id: crypto.randomUUID(), expected_version: source?.version || 0, active, schema: { title, scope: chartScope, fields: reviewFields } },
      })}>{draft ? 'Retry unchanged publication' : 'Publish version'}</Button>{!draft && <Button type="button" variant="outline" onClick={() => {
        editingReview.current = true;
        setError('');
        setReviewFields(null);
      }}>Edit definition</Button>}</div>
    </section>}
  </form>;
}

export function ConfiguredChartBuilder({ templateId }) {
  const scope = useConfiguredChartScope();
  const canPublish = useCanPublishChart();
  const source = useQuery({ queryKey: configuredChartKeys(scope, 'template', templateId), queryFn: ({ signal }) => chartApi.template(templateId, signal), enabled: Boolean(scope && canPublish && templateId), retry: false });
  return <PageShell>
    <PageHeader title={templateId ? 'Edit chart template' : 'New chart template'} actions={<Button asChild variant="outline"><Link to="/charts/templates">Back to templates</Link></Button>} />
    {!canPublish && <PageState variant="error" title="Current template publication access is required" />}
    {canPublish && templateId && source.isPending && <PageState variant="loading" title="Loading chart definition" />}
    {canPublish && templateId && source.isError && <PageState variant="error" title="Chart definition could not be loaded" action={() => source.refetch()} />}
    {canPublish && (!templateId || source.isSuccess) && <ChartDefinitionEditor key={`${scope}:${templateId || 'new'}:${source.data?.version || 0}`} source={source.data} scope={scope} canPublish={canPublish} />}
  </PageShell>;
}
