import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { History, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { PageState } from '@/shared/components/page/PageState';
import { noteTemplateHistoryApi, readTemplateEvidence } from '../api/templateHistory';
import { noteKeys } from '../keys';
import { templateSchema } from '../model';
import { TemplateEvidence } from './TemplateEvidence';

const dateLabel = (value) => new Date(value).toLocaleString();
function RevisionEvidence({ id, selected, scope, canWrite, locked, onCopy, onDenied }) {
  const query = useQuery({ queryKey: noteKeys.templateVersion(scope, id, selected.id), queryFn: ({ signal }) => readTemplateEvidence(() => noteTemplateHistoryApi.version(id, selected.id, { signal, expected: selected }), signal, onDenied), retry: false, staleTime: 0, gcTime: 0, refetchOnMount: 'always' });
  if (query.isError) return <PageState fullHeight={false} variant="error" title="Revision unavailable" description="This exact saved revision could not be confirmed. Earlier content is hidden." action={() => query.refetch()} />;
  if (query.isFetching || !query.isFetchedAfterMount || !query.data) return <div role="status" aria-label="Loading saved revision" className="flex flex-col gap-3"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-28 w-full" /></div>;
  const revision = query.data; const malformed = templateSchema(revision.body_template).kind === 'invalid';
  return <section aria-label={`Saved revision ${revision.version}`} className="min-w-0 space-y-3 p-3 [overflow-wrap:anywhere]">
    <header><h3 className="font-semibold">Saved revision {revision.version}</h3><p className="text-sm text-muted-foreground">{dateLabel(revision.created_at)} · {revision.imported_legacy ? 'Imported historical evidence' : 'Recorded revision'}</p></header>
    <dl className="grid gap-3 text-sm @[29rem]:grid-cols-2"><div><dt className="text-muted-foreground">Availability recorded in this revision</dt><dd>{revision.is_active ? 'Active' : 'Inactive'}</dd></div><div><dt className="text-muted-foreground">Current template availability</dt><dd>{revision.current_template.is_active ? 'Active' : 'Inactive'} · revision {revision.current_template.version}</dd></div><div><dt className="text-muted-foreground">Recorded by</dt><dd>{revision.created_by_display_name || (revision.created_by_user_id ? 'Author name unavailable' : 'Not recorded')}</dd></div>{revision.change_summary && <div><dt className="text-muted-foreground">Recorded change summary</dt><dd className="whitespace-pre-wrap break-words">{revision.change_summary}</dd></div>}</dl>
    <TemplateEvidence template={revision} showContext={false} />
    <details className="min-w-0 rounded-lg border p-3"><summary className="cursor-pointer text-sm font-medium">Original recorded content</summary><pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-words text-xs">{revision.body_template}</pre></details>
    {malformed && <Alert><AlertDescription>This historical structure is read-only. It cannot seed a new template; create a separately reviewed template from the catalog.</AlertDescription></Alert>}
    {canWrite ? <Button type="button" disabled={locked || malformed} onClick={() => onCopy(revision)}><Copy aria-hidden="true" />{revision.current_template.visibility === 'private' ? 'Create private copy' : 'Create shared copy'}</Button> : null}
  </section>;
}
export function TemplateHistory({ id, scope, canWrite, locked, onCopy, onDenied }) {
  const [cursor, setCursor] = useState(null); const [previous, setPrevious] = useState([]); const [selected, setSelected] = useState(null);
  const query = useQuery({ queryKey: noteKeys.templateHistory(scope, id, cursor), queryFn: ({ signal }) => readTemplateEvidence(() => noteTemplateHistoryApi.history(id, { limit: 25, cursor: cursor || undefined }, { signal }), signal, onDenied), retry: false, staleTime: 0, gcTime: 0, refetchOnMount: 'always' });
  const loading = query.isFetching || !query.isFetchedAfterMount;
  return <Card className="@container min-w-0 gap-3 py-4"><CardHeader className="px-4"><CardTitle className="flex items-center gap-2"><History aria-hidden="true" className="size-4 shrink-0" />Revision history</CardTitle><CardDescription>Saved evidence, newest first. Open a revision to read its exact recorded content.</CardDescription></CardHeader><CardContent className="min-w-0 px-4">{query.isError ? <PageState fullHeight={false} variant="error" title="History unavailable" description="This history page could not be confirmed." action={() => query.refetch()} /> : loading ? <div role="status" aria-label="Loading revision history" className="flex flex-col gap-3"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div> : query.data?.rows.length ? (
    <div className="flex min-w-0 flex-col gap-2">
      {query.data.rows.map((row) => {
        const expanded = selected?.id === row.id;
        return <div key={row.id} className={expanded ? 'min-w-0 rounded-xl border' : 'min-w-0'}>
          <Button type="button" variant={expanded ? 'secondary' : 'outline'} aria-expanded={expanded}
            className="h-auto w-full min-w-0 flex-wrap justify-between gap-2 px-3 py-2 text-left whitespace-normal"
            onClick={() => setSelected(expanded ? null : row)}>
            <span className="flex min-w-0 flex-[1_1_13rem] flex-col gap-1 [overflow-wrap:anywhere]">
              <span>Revision {row.version} · {row.title}</span>
              <span className="text-xs font-normal text-muted-foreground">{dateLabel(row.created_at)}{row.imported_legacy ? ' · Imported' : ''}</span>
            </span>
            <Badge variant="outline" className="shrink-0">{row.is_active ? 'Recorded active' : 'Recorded inactive'}</Badge>
          </Button>
          {expanded && <RevisionEvidence {...{ id, selected, scope, canWrite, locked, onCopy, onDenied }} />}
        </div>;
      })}
    </div>
  ) : <p className="text-sm text-muted-foreground">No saved revisions were returned for this page.</p>}</CardContent><CardFooter className="flex flex-wrap items-center gap-2 border-t px-4 pt-3"><Button type="button" variant="outline" disabled={loading || !previous.length} onClick={() => { setCursor(previous.at(-1)); setPrevious((old) => old.slice(0, -1)); setSelected(null); }}>Newer revisions</Button><Button type="button" variant="outline" disabled={loading || query.isError || !query.data?.hasNext} onClick={() => { setPrevious((old) => [...old, cursor]); setCursor(query.data.cursor); setSelected(null); }}>Older revisions</Button><span className="text-xs text-muted-foreground">Up to 25 revisions per page</span></CardFooter></Card>;
}
