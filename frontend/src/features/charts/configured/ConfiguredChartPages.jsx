import { useState } from 'react';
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

const selectStyle = 'h-9 rounded-md border border-input bg-background px-2';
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
        <Table aria-label="Chart templates"><TableHeader><TableColumn isRowHeader>Template</TableColumn><TableColumn>Scope</TableColumn><TableColumn>Status</TableColumn></TableHeader><TableBody>{rows.map(row => <TableRow key={row.id} id={row.id}><TableCell>{canPublish ? <Link className="text-primary underline" to={`/charts/builder/${row.id}`}>{row.title}</Link> : row.title}<p className="text-xs text-muted-foreground">Version {row.version}</p></TableCell><TableCell className="capitalize">{row.scope}</TableCell><TableCell>{row.active ? 'Active' : 'Retired'}</TableCell></TableRow>)}</TableBody></Table>)}
      {query.hasNextPage && <Button type="button" variant="outline" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>Load more</Button>}
    </div>
  </PageShell>;
}

function ChartDefinitionEditor({ source, scope, canPublish }) {
  const [title, setTitle] = useState(source?.schema.title || newChart.title);
  const [chartScope, setChartScope] = useState(source?.schema.scope || newChart.scope);
  const [schema, setSchema] = useState(() => JSON.stringify(source?.schema.fields || newChart.fields, null, 2));
  const [active, setActive] = useState(source?.active ?? true);
  const [confirming, setConfirming] = useState(false);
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
      setConfirming(true);
    } catch {
      setError('Enter a valid JSON array of chart fields.');
    }
  }

  function applyPreset(event) {
    if (!event.target.value) return;
    const preset = chartPresets[Number(event.target.value) - 1];
    setTitle(preset.title);
    setChartScope(preset.scope);
    setSchema(JSON.stringify(preset.fields, null, 2));
  }

  return <form className="max-w-3xl space-y-4 px-4 py-6 sm:px-6" onSubmit={review}>
    <fieldset className="space-y-4" disabled={!canPublish || confirming || Boolean(draft)}>
      <legend className="sr-only">Chart definition</legend>
      {!source && <label className="grid gap-1 text-sm">Starter template<select className={selectStyle} defaultValue="" onChange={applyPreset}><option value="">Custom chart</option>{chartPresets.map((preset, index) => <option key={preset.title} value={index + 1}>{preset.title}</option>)}</select></label>}
      <label className="grid gap-1 text-sm">Template name<Input required maxLength={100} value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label className="grid gap-1 text-sm">Assignment scope<select className={selectStyle} value={chartScope} onChange={event => setChartScope(event.target.value)}><option value="patient">Patient</option><option value="encounter">Visit</option><option value="admission">Admission</option></select></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={active} onChange={event => setActive(event.target.checked)} /> Available for new assignments</label>
      <label className="grid gap-1 text-sm">Field definitions (JSON)<Textarea rows={16} maxLength={48_000} className="font-mono" value={schema} onChange={event => setSchema(event.target.value)} /></label>
      <Button type="submit">Review publication</Button>
    </fieldset>
    {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    {confirming && <div className="space-y-2 rounded-md border p-4" aria-label="Review chart publication">
      <p className="text-sm">Publish version {(source?.version || 0) + 1} of {title}? Existing assignments retain their published version.</p>
      <div className="flex flex-wrap gap-2"><Button type="button" disabled={!canPublish || mutation.isPending} onClick={() => publish(draft || {
        id: source?.id || crypto.randomUUID(),
        payload: { client_request_id: crypto.randomUUID(), expected_version: source?.version || 0, active, schema: { title, scope: chartScope, fields: JSON.parse(schema) } },
      })}>{draft ? 'Retry unchanged publication' : 'Publish version'}</Button>{!draft && <Button type="button" variant="outline" onClick={() => setConfirming(false)}>Edit definition</Button>}</div>
    </div>}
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
