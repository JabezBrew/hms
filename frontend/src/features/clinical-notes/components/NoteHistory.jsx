import { lazy, Suspense, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { noteWorkspaceApi } from '../api/workspace';
import { protectedNoteQuery } from '../hooks/useProtectedNote';
import { noteKeys } from '../keys';

const NoteVersionChanges = lazy(() => import('./NoteVersionChanges'));
const loading = query => query.isFetching || !query.isFetchedAfterMount || !query.data;
const recordedAt = value => new Date(value).toLocaleString(undefined, { hour12: false });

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

function ComparisonBody({ needPage, adjacent, previous, selected, prior, evidence }) {
  if (needPage && adjacent.isError) return <Unavailable query={adjacent}>The previous version could not be located.</Unavailable>;
  if (needPage && loading(adjacent)) return <p role="status">Finding previous version…</p>;
  if (!previous || previous === selected.id) return <p role="alert">The previous version is unavailable for comparison.</p>;
  if (prior.isError) return <Unavailable query={prior}>The previous version could not be confirmed.</Unavailable>;
  if (loading(prior)) return <p role="status">Loading previous version…</p>;
  return <Suspense fallback={<p role="status">Comparing versions…</p>}>
    <NoteVersionChanges before={prior.data.body} after={evidence.body} />
  </Suspense>;
}

function usePreviousVersion({ context, selected, previousId, nextCursor, showChanges }) {
  // At a page boundary one adjacent metadata page can identify the predecessor.
  // A linked timeline amendment already carries both immutable version IDs.
  const needPage = showChanges && !previousId && Boolean(nextCursor);
  const adjacent = useQuery({ ...historyQuery(context, nextCursor), enabled: needPage });
  const previous = previousId || (needPage && !loading(adjacent) && !adjacent.isError
    ? adjacent.data.rows.find(row => row.version === selected.version - 1)?.id : null);
  const prior = useQuery({
    ...versionQuery(context, previous, selected.version - 1),
    enabled: showChanges && Boolean(previous) && previous !== selected.id,
  });
  return { needPage, adjacent, previous, prior };
}

function VersionComparison({ context, selected, previousId, nextCursor }) {
  const [showChanges, setShowChanges] = useState(selected.version > 1);
  const current = useQuery(versionQuery(context, selected.id, selected.version));
  const comparison = usePreviousVersion({ context, selected, previousId, nextCursor, showChanges });

  if (current.isError) return <Unavailable query={current}>The selected version could not be confirmed.</Unavailable>;
  if (loading(current)) return <p role="status">Loading selected version…</p>;

  const evidence = current.data;
  return <section aria-label="Historical note version" className="min-w-0 space-y-2 border-b pb-4 [overflow-wrap:anywhere]">
    <h4 className="font-medium">{showChanges ? `Changes from version ${evidence.version - 1} to ${evidence.version}` : `Recorded version ${evidence.version}`}</h4>
    <p className="text-sm">{evidence.recorded_by_display_name || 'Author not recorded'} · <time dateTime={evidence.created_at} className="font-mono text-xs">{recordedAt(evidence.created_at)}</time></p>
    {evidence.edit_reason && <p className="whitespace-pre-wrap text-sm"><strong>Reason</strong> · {evidence.edit_reason}</p>}
    {evidence.version > 1 && <div role="group" aria-label="Version view" className="inline-flex rounded-lg bg-muted p-1">
      <Button type="button" size="sm" variant={showChanges ? 'outline' : 'ghost'} aria-pressed={showChanges} onClick={() => setShowChanges(true)}>Changes</Button>
      <Button type="button" size="sm" variant={!showChanges ? 'outline' : 'ghost'} aria-pressed={!showChanges} onClick={() => setShowChanges(false)}>Recorded text</Button>
    </div>}
    {showChanges
      ? <ComparisonBody {...comparison} selected={selected} evidence={evidence} />
      : <div className="whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]">{evidence.body}</div>}
  </section>;
}

export function NoteHistory({ id, patientId, scope, onDenied, initialVersion, autoSelect = false }) {
  const [pages, setPages] = useState([null]);
  const [selection, setSelection] = useState(initialVersion);
  const heading = useRef(null);
  const context = { id, patientId, scope, onDenied };
  const query = useQuery(historyQuery(context, pages.at(-1)));

  if (query.isError) return <Unavailable query={query}>History could not be confirmed.</Unavailable>;
  if (loading(query)) return <p role="status">Loading recorded versions…</p>;

  const { rows, hasNext, cursor } = query.data;
  const selected = selection || (autoSelect || rows[0]?.version > 1 ? rows[0] : null);
  const previousId = selected?.previousId || rows.find(row => row.version === selected?.version - 1)?.id;
  const nextCursor = hasNext && selected?.id === rows.at(-1)?.id ? cursor : null;
  const move = next => {
    setPages(next);
    setSelection(null);
  };

  return <section aria-label="Recorded note history" className="flex min-w-0 flex-col gap-3">
    <h3 ref={heading} tabIndex={-1} className="scroll-mt-44 font-medium">Recorded versions</h3>
    {selected && <VersionComparison key={selected.id} {...{ context, selected, previousId, nextCursor }} />}
    <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
      {rows.map(item => <Button key={item.id} type="button" variant={selected?.id === item.id ? 'secondary' : 'ghost'}
        aria-pressed={selected?.id === item.id} className="h-auto justify-start whitespace-normal py-2 text-left"
        onClick={() => {
          setSelection(item);
          heading.current?.focus({ preventScroll: true });
          heading.current?.scrollIntoView?.({ block: 'start' });
        }}>
        <span className="flex min-w-0 flex-col gap-0.5 [overflow-wrap:anywhere]">
          <span>Version {item.version} · {recordedAt(item.created_at)}</span>
          <span className="text-xs text-muted-foreground">{item.recorded_by_display_name || 'Historical author not recorded'}{item.edit_reason && ` · ${item.edit_reason}`}</span>
        </span>
      </Button>)}
      {!rows.length && <p>No version evidence was returned.</p>}
    </div>
    {(pages.length > 1 || hasNext) && <nav aria-label="Note history pages" className="flex flex-wrap gap-2">
      {pages.length > 1 && <Button type="button" variant="outline" size="sm" onClick={() => move(pages.slice(0, -1))}>Previous versions</Button>}
      {hasNext && <Button type="button" variant="outline" size="sm" onClick={() => move([...pages, cursor])}>Older versions</Button>}
    </nav>}
  </section>;
}
