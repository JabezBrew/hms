import { lazy, Suspense, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import ArrowLeftRight from 'lucide-react/dist/esm/icons/arrow-left-right.js';
import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right.js';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import User from 'lucide-react/dist/esm/icons/user.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import ChronicleNoteBody from '@/components/chronicle/ChronicleNoteBody';
import { versionSections } from '../versionSections';
import { Button } from '@/components/ui/button';
import { noteWorkspaceApi } from '../api/workspace';
import { protectedNoteQuery } from '../hooks/useProtectedNote';
import { noteKeys } from '../keys';

const NoteVersionChanges = lazy(() => import('./NoteVersionChanges'));
const loading = query => query.isFetching || !query.isFetchedAfterMount || !query.data;
const timestamps = new Intl.DateTimeFormat(undefined, {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const recordedAt = value => timestamps.format(new Date(value));

function historyQuery({ id, patientId, scope, onDenied }, cursor) {
  return protectedNoteQuery(
    noteKeys.history(scope, patientId, id, cursor),
    signal => noteWorkspaceApi.history(id, { limit: 20, cursor: cursor || undefined }, { signal, patientId }),
    onDenied,
  );
}

function versionQuery({ id, patientId, scope, onDenied }, versionId, number) {
  return protectedNoteQuery(
    noteKeys.version(scope, patientId, id, versionId),
    async signal => {
      const evidence = await noteWorkspaceApi.version(id, versionId, { signal, patientId });
      if (evidence.version !== number) throw new Error('The recorded version number did not match.');
      return evidence;
    },
    onDenied,
  );
}

function Unavailable({ query, children }) {
  return <p role="alert" className="text-sm">
    {children} <Button type="button" size="sm" variant="link" onClick={() => query.refetch()}>Retry</Button>
  </p>;
}

function VersionCard({ item, current, active, marker, onClick }) {
  const author = item.recorded_by_display_name || 'Author not recorded';
  return <button type="button" onClick={onClick} aria-pressed={active}
    aria-label={`Version ${item.version} · ${recordedAt(item.created_at)} · ${author}${current ? ' · Current' : ''}${marker ? ' · ' + marker : ''}`}
    className={cn(
      'block w-full min-w-0 rounded-lg border p-3 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring',
      '@max-[36rem]/versions:grid @max-[36rem]/versions:grid-cols-[auto_minmax(0,1fr)] @max-[36rem]/versions:gap-x-2 @max-[36rem]/versions:px-2 @max-[36rem]/versions:py-1.5',
      active ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/50 hover:bg-muted/50',
    )}>
    <span className="row-span-2 flex items-center gap-1 @min-[36rem]/versions:mb-1.5 @min-[36rem]/versions:gap-2">
      {current && <Badge variant="outline" className="px-1.5 text-xs">Current</Badge>}
      <span className="font-mono text-muted-foreground">v{item.version}</span>
      {marker && <Badge className="px-1.5 text-xs">{marker}</Badge>}
      {active && !marker && <ChevronRight aria-hidden="true" className="ml-auto size-4 text-primary @max-[36rem]/versions:hidden" />}
    </span>
    <span className="flex items-center gap-1.5 text-muted-foreground @max-[36rem]/versions:justify-end">
      <Clock aria-hidden="true" className="size-3 shrink-0" />
      <time dateTime={item.created_at}>{recordedAt(item.created_at)}</time>
    </span>
    <span className="flex items-center gap-1.5 text-muted-foreground @max-[36rem]/versions:justify-end @min-[36rem]/versions:mt-1">
      <User aria-hidden="true" className="size-3 shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{author}</span>
    </span>
    {item.edit_reason && <span className="mt-1 block truncate text-muted-foreground @max-[36rem]/versions:hidden">“{item.edit_reason}”</span>}
  </button>;
}

function VersionAttribution({ evidence, numbered }) {
  return <div className="space-y-1 text-sm">
    <p className="flex flex-wrap items-baseline gap-x-2">
      {numbered && <strong>v{evidence.version}</strong>}
      <span className="font-medium">{evidence.recorded_by_display_name || 'Author not recorded'}</span>
      <time className="text-xs text-muted-foreground" dateTime={evidence.created_at}>{recordedAt(evidence.created_at)}</time>
    </p>
    {evidence.edit_reason && <p className="whitespace-pre-wrap text-muted-foreground">{evidence.edit_reason}</p>}
  </div>;
}

function ComparisonBody({ needPage, adjacent, previous, selected, prior, evidence, earlier }) {
  if (needPage && adjacent.isError) return <Unavailable query={adjacent}>The previous version could not be located.</Unavailable>;
  if (needPage && loading(adjacent)) return <p role="status">Finding previous version…</p>;
  if (!previous || previous === selected.id) return <p role="alert">The previous version is unavailable for comparison.</p>;
  if (prior.isError) return <Unavailable query={prior}>{earlier ? 'The earlier version could not be confirmed.' : 'The previous version could not be confirmed.'}</Unavailable>;
  if (loading(prior)) return <p role="status">Loading previous version…</p>;
  return <Suspense fallback={<p role="status">Comparing versions…</p>}>
    {earlier && <VersionAttribution evidence={prior.data} numbered />}
    <NoteVersionChanges before={prior.data.body} after={evidence.body} />
  </Suspense>;
}

function usePreviousVersion({ context, selected, previousId, nextCursor, showChanges, earlier }) {
  // At a page boundary one adjacent metadata page can identify the predecessor.
  // A linked timeline amendment already carries both immutable version IDs.
  const needPage = showChanges && !previousId && Boolean(nextCursor);
  const adjacent = useQuery({ ...historyQuery(context, nextCursor), enabled: needPage });
  const previous = previousId || (needPage && !loading(adjacent) && !adjacent.isError
    ? adjacent.data.rows.find(row => row.version === selected.version - 1)?.id : null);
  const prior = useQuery({
    ...versionQuery(context, previous, earlier?.version ?? selected.version - 1),
    enabled: showChanges && Boolean(previous) && previous !== selected.id,
  });
  return { needPage, adjacent, previous, prior };
}

function RecordedText({ body }) {
  const record = versionSections(body);
  if (!record) return <ChronicleNoteBody content={body} />;
  const hasEmptyFields = [...record.fields.values()].some(field => field.value === null || !String(field.value).trim());
  return <section aria-label="Recorded text" className="space-y-3">
    <ChronicleNoteBody data={record.parsed} />
    {hasEmptyFields && <details>
      <summary className="cursor-pointer text-sm text-muted-foreground">Original text including empty fields</summary>
      <ChronicleNoteBody content={body} />
    </details>}
  </section>;
}

function VersionComparison({ context, selected, previousId, nextCursor, earlier }) {
  const [showChanges, setShowChanges] = useState(selected.version > 1);
  const current = useQuery(versionQuery(context, selected.id, selected.version));
  const comparison = usePreviousVersion({ context, selected, previousId, nextCursor, showChanges, earlier });

  if (current.isError) return <Unavailable query={current}>The selected version could not be confirmed.</Unavailable>;
  if (loading(current)) return <p role="status">Loading selected version…</p>;

  const evidence = current.data;
  const from = earlier?.version ?? evidence.version - 1;
  return <section aria-label="Historical note version" className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
      <h4 className="font-semibold">
        {showChanges ? <>
          <span className="sr-only">{`Changes from version ${from} to ${evidence.version}`}</span>
          <span aria-hidden="true" className="flex flex-wrap items-center gap-2">
            <span className="badge-chronicle-rose">Version {from}</span>
            <ArrowRight className="size-4 text-muted-foreground" />
            <span className="badge-chronicle-emerald">Version {evidence.version}</span>
          </span>
        </> : `Recorded version ${evidence.version}`}
      </h4>
      {evidence.version > 1 && <div role="group" aria-label="Version view" className="inline-flex flex-wrap rounded-lg bg-muted p-1">
        <Button type="button" size="sm" variant={showChanges ? 'outline' : 'ghost'} aria-pressed={showChanges} onClick={() => setShowChanges(true)}>Changes</Button>
        <Button type="button" size="sm" variant={!showChanges ? 'outline' : 'ghost'} aria-pressed={!showChanges} onClick={() => setShowChanges(false)}>Recorded text</Button>
      </div>}
    </div>
    <VersionAttribution evidence={evidence} numbered={earlier && showChanges} />
    {showChanges
      ? <ComparisonBody {...comparison} selected={selected} evidence={evidence} earlier={earlier} />
      : <RecordedText body={evidence.body} />}
  </section>;
}

export function NoteHistory(props) {
  const { id, patientId, scope, initialVersion } = props;
  const key = JSON.stringify([noteKeys.detail(scope, patientId, id), initialVersion?.id]);
  return <HistorySelection key={key} {...props} />;
}

// Keep only two immutable references when paging. Fetch bodies once both
// selections are known, using the same protected reads as adjacent changes.
function toggleVersion(pair, { id, version }) {
  if (pair.some(item => item.id === id)) return pair.filter(item => item.id !== id);
  const item = { id, version };
  if (pair.length !== 1 || pair[0].version === version) return [item];
  return version < pair[0].version ? [item, pair[0]] : [pair[0], item];
}

function HistorySelection({ id, patientId, scope, onDenied, initialVersion, currentVersion, autoSelect = false }) {
  const [pages, setPages] = useState([null]);
  const [selection, setSelection] = useState(initialVersion);
  const [pair, setPair] = useState(null);
  const content = useRef(null);
  const context = { id, patientId, scope, onDenied };
  const query = useQuery(historyQuery(context, pages.at(-1)));

  if (query.isError) return <Unavailable query={query}>History could not be confirmed.</Unavailable>;
  if (loading(query)) return <p role="status">Loading recorded versions…</p>;

  const { rows, hasNext, cursor } = query.data;
  const latest = currentVersion ?? (pages.length === 1 ? rows[0]?.version : undefined);
  const selected = pair ? pair[1] : selection || (autoSelect || rows[0]?.version > 1 ? rows[0] : null);
  const earlier = pair?.[1] && pair[0];
  const previousId = earlier?.id || selected?.previousId || rows.find(row => row.version === selected?.version - 1)?.id;
  const nextCursor = !pair && hasNext && selected?.id === rows.at(-1)?.id ? cursor : null;
  const pressed = item => pair ? pair.some(row => row.id === item.id) : selected?.id === item.id;
  const choose = item => {
    if (pair) {
      const next = toggleVersion(pair, item);
      setPair(next);
      if (next.length < 2) return;
    } else setSelection(item);
    if (content.current) content.current.scrollTop = 0;
  };
  const move = next => {
    setPages(next);
    setSelection(null);
  };

  return <section aria-label="Recorded note history" className="@container/versions min-w-0">
    <div className="grid min-w-0 gap-4 @min-[36rem]/versions:grid-cols-[min(35%,16rem)_minmax(0,1fr)] @min-[36rem]/versions:h-[var(--history-pane-height,clamp(13rem,calc(100dvh-16rem),26rem))]">
      <div className="flex min-h-0 min-w-0 flex-col gap-2 border-b pb-3 @min-[36rem]/versions:border-b-0 @min-[36rem]/versions:border-r @min-[36rem]/versions:pr-4 @min-[36rem]/versions:pb-0">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h3 className="font-mono text-xs uppercase text-muted-foreground">Versions</h3>
          {(pair || rows.length > 1 || hasNext || pages.length > 1) && (
            <Button type="button" size="sm" variant={pair ? 'secondary' : 'ghost'}
              className="px-2 text-xs pointer-coarse:min-h-10" aria-pressed={Boolean(pair)}
              aria-label={pair ? 'Cancel comparison' : 'Compare versions'}
              onClick={() => setPair(pair ? null : [])}>
              <ArrowLeftRight aria-hidden="true" />{pair ? 'Cancel' : 'Compare'}
            </Button>
          )}
        </div>
        <div className="max-h-[min(24dvh,10rem)] min-h-0 space-y-1 @min-[36rem]/versions:space-y-2 overflow-y-auto overscroll-contain p-0.5 @min-[36rem]/versions:max-h-none">
          {rows.map(item => <VersionCard key={item.id} item={item}
            active={pressed(item)} current={item.version === latest}
            marker={pair && pressed(item) ? (pair[0].id === item.id ? 'A' : 'B') : null}
            onClick={() => choose(item)} />)}
          {!rows.length && <p className="text-sm text-muted-foreground">No versions available.</p>}
        </div>
        {(pages.length > 1 || hasNext) && <nav aria-label="Note history pages" className="flex flex-wrap gap-1">
          {pages.length > 1 && <Button type="button" variant="outline" size="sm" onClick={() => move(pages.slice(0, -1))}>Previous versions</Button>}
          {hasNext && <Button type="button" variant="outline" size="sm" onClick={() => move([...pages, cursor])}>Older versions</Button>}
        </nav>}
      </div>
      <div ref={content} tabIndex={0} role="region" aria-label="Version detail"
        className="min-h-0 min-w-0 focus-visible:outline-2 focus-visible:outline-ring @min-[36rem]/versions:overflow-y-auto @min-[36rem]/versions:overscroll-contain @min-[36rem]/versions:pr-2">
        {selected ? <VersionComparison key={selected.id} {...{ context, selected, previousId, nextCursor, earlier }} />
          : <div role="status" className="flex h-full flex-col items-center justify-center gap-3 py-4 text-center text-sm text-muted-foreground">
            <FileText className="size-10 opacity-40" aria-hidden="true" />
            {!pair ? 'Select a version to view its content.' : pair.length
              ? `Version ${pair[0].version} selected. Choose another version.`
              : 'Select two versions to compare.'}
          </div>}
      </div>
    </div>
  </section>;
}
