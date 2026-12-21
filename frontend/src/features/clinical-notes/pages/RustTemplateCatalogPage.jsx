import { useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { StaticCatalogLoading } from '@/shared/components/StaticCatalogLoading';
import { useTemplateCatalog } from '../hooks/useTemplateCatalog';
import { PageState } from '@/shared/components/page/PageState';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { useNoteAccess } from '../hooks/useNoteAccess';
import { useNoteCommand } from '../hooks/useNoteCommand';
import { noteWorkspaceApi } from '../api/workspace';
import { noteKeys } from '../keys';
import { TemplateRevisionDialog } from '../components/TemplateRevisionDialog';
import { TemplateEvidence } from '../components/TemplateEvidence';
import { inferClinicalNoteTypeForRole } from '../noteTypes';
import { NOTE_TYPES, templateSchema } from '../model';
import { sharedCopyDraft } from '../templateModel';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TemplateHistory } from '../components/TemplateHistory';
import { readTemplateEvidence } from '../api/templateHistory';
import { canReadNoteTemplateCatalog, NOTE_TEMPLATE_CATALOG_PATH } from '../templateAccess';
import { TemplateReviewPanel } from '../components/TemplateReviewPanel';

function CurrentTemplateActions({ source, canWrite, locked, onEdit, showReview, onReview }) {
  const malformed = templateSchema(source.body_template).kind === 'invalid';
  if (malformed && !source.is_active) return <p className="text-sm text-muted-foreground">This historical template is already inactive. Its original evidence remains available to read.</p>;
  if (!canWrite || !source.can_manage) return <p className="text-sm text-muted-foreground">Changes require current owner or explicit administrative authority and clinical management permission.</p>;
  return <div className="flex flex-wrap gap-2">
    <Button type="button" variant="outline" disabled={locked} onClick={() => onEdit(source)}>{malformed ? 'Deactivate historical template' : 'Edit template and availability'}</Button>
    {!malformed && !showReview && <Button type="button" variant="outline" onClick={onReview}>Revision review</Button>}
  </div>;
}

function CurrentTemplate({ id, scope, canWrite, locked, onEdit, onDenied, controller, showReview, onReview }) {
  const query = useQuery({ queryKey: noteKeys.template(scope, id), queryFn: ({ signal }) => readTemplateEvidence(() => noteWorkspaceApi.template(id, { signal }), signal, onDenied), retry: false, staleTime: 0, gcTime: 0, refetchOnMount: 'always' });
  if (query.isError) return <PageState fullHeight={false} variant="error" title="Template unavailable" description="The current template could not be confirmed. Cached content is hidden." action={() => query.refetch()} />;
  if (!query.isFetchedAfterMount || query.isFetching || !query.data) return <p role="status">Loading current template…</p>;
  return <div className="flex flex-col gap-3">
    <TemplateEvidence template={query.data} />
    <CurrentTemplateActions source={query.data} {...{ canWrite, locked, onEdit, showReview, onReview }} />
    {showReview && query.data.can_manage && <TemplateReviewPanel source={query.data} scope={scope} controller={controller} onDraft={(source) => onEdit(source, true)} onDenied={onDenied} locked={locked} />}
  </div>;
}
function Catalog({ scope, canManageTemplates, user, onDenied }) {
  const meta = usePageMeta({ title: 'Clinical note templates | HMS', breadcrumbs: [{ label: 'Clinical note templates', path: NOTE_TEMPLATE_CATALOG_PATH }] });
  const controller = useNoteCommand(scope, null);
  const [search, setSearch] = useState(''); const [term, setTerm] = useState(''); const [activity, setActivity] = useState('active'); const [cursor, setCursor] = useState(null); const [previous, setPrevious] = useState([]);
  const [selected, setSelected] = useState(null); const [editor, setEditor] = useState(null); const [editorOpen, setEditorOpen] = useState(false);
  const [reviewTemplate, setReviewTemplate] = useState(null);
  const details = useRef(null);
  const selectedButton = useRef(null);
  const previousButton = useRef(null);
  useLayoutEffect(() => {
    if (selected) details.current?.querySelector('[role="tab"]')?.focus();
    else if (previousButton.current?.isConnected) previousButton.current.focus();
    previousButton.current = null;
  }, [selected]);
  const params = { limit: 25, search: term || undefined, activity, cursor: cursor || undefined };
  const query = useTemplateCatalog({ scope, params, search, onDenied });
  const loading = !query.isFetchedAfterMount || query.isFetching;
  const locked = controller.busy || controller.unknown;
  const edit = (source = null, proposed = false) => { if (locked) return; controller.reset(); setEditor({ source, proposed, key: crypto.randomUUID() }); setEditorOpen(true); };
  const copy = (revision) => { if (locked || !canManageTemplates) return; controller.reset(); setEditor({ source: null, seedDraft: sharedCopyDraft(revision), key: crypto.randomUUID() }); setEditorOpen(true); };
  const resetPage = () => {
    setCursor(null);
    setPrevious([]);
    setSelected(null);
    setReviewTemplate(null);
  };
  const decisionPending = controller.frozen?.kind === 'templateReviewDecision';
  return <PageShell>{meta}<PageHeader title="Clinical note templates" actions={canManageTemplates ? <Button type="button" disabled={locked} onClick={() => edit()}>Create note template</Button> : null} /><div className="@container flex min-w-0 flex-col gap-4 p-4 sm:px-6">
    {controller.unknown && !editorOpen && <Alert variant="destructive"><AlertDescription>A template change still needs its saved result checked. {decisionPending ? <div className="flex flex-wrap gap-2"><Button type="button" variant="link" disabled={controller.busy} onClick={() => controller.run(null, true)}>Check original template result</Button><Button type="button" variant="link" disabled={controller.busy || !canManageTemplates} onClick={() => controller.run()}>Retry exact review action</Button></div> : <Button type="button" variant="link" onClick={() => setEditorOpen(true)}>Review pending template change</Button>}</AlertDescription></Alert>}
    <form className="grid grid-cols-2 items-end gap-3 @[34rem]:grid-cols-[minmax(0,1fr)_10rem_auto]"
      onSubmit={(event) => { event.preventDefault(); setTerm(search.trim()); resetPage(); }}>
      <div className="col-span-full grid min-w-0 gap-2 @[34rem]:col-span-1">
        <Label htmlFor="template-catalog-search">Search template titles</Label>
        <Input id="template-catalog-search" type="search" value={search} maxLength={160} onChange={(event) => setSearch(event.target.value)} />
      </div>
      <div className="grid min-w-0 gap-2">
        <Label htmlFor="template-catalog-activity">Availability</Label>
        <Select value={activity} onValueChange={(value) => { setActivity(value); resetPage(); }}>
          <SelectTrigger className="w-full" id="template-catalog-activity"><SelectValue /></SelectTrigger>
          <SelectContent><SelectGroup>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="inactive">Inactive</SelectItem>
            <SelectItem value="all">All templates</SelectItem>
          </SelectGroup></SelectContent>
        </Select>
      </div>
      <Button type="submit" variant="outline" className="px-2 @[34rem]:px-4">Search templates</Button>
    </form>
    {search.trim() !== term && <p className="text-sm text-muted-foreground" role="status">Press Enter or select Search templates to apply the changed title.</p>}
    <div className="grid min-w-0 items-start gap-5 @[42rem]:grid-cols-[minmax(15rem,1fr)_minmax(0,1.65fr)]">
      <section aria-label="Template catalog" className={selected ? 'hidden min-w-0 @[42rem]:block' : 'min-w-0'}>
        {query.isError ? <PageState fullHeight={false} variant="error" title="Templates unavailable" description="This catalog page could not be confirmed." action={() => query.refetch()} />
          : loading ? <StaticCatalogLoading rows={query.catalogMetadata?.rows} className="grid gap-2" rowClassName="h-16">Loading template page…</StaticCatalogLoading>
            : query.data?.rows.length ? <div className="divide-y rounded-xl border bg-card">
              {query.data.rows.map((item) => (
                <Button key={item.id} type="button" variant="ghost" aria-pressed={selected === item.id}
                  aria-controls="template-details" ref={selected === item.id ? selectedButton : null}
                  className="relative h-auto w-full min-w-0 justify-start rounded-none px-3 py-2.5 text-left whitespace-normal first:rounded-t-xl last:rounded-b-xl focus-visible:z-10 aria-pressed:bg-secondary aria-pressed:text-secondary-foreground"
                  onClick={() => setSelected(item.id)}>
                  <span className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
                    <span>{item.title}</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      {NOTE_TYPES.find(([type]) => type === item.note_type)?.[1]} · Revision {item.version} · {item.is_active ? 'Active' : 'Inactive'}{item.visibility === 'private' ? ' · Private' : ''}
                    </span>
                  </span>
                </Button>
              ))}
            </div> : <p className="text-sm text-muted-foreground">No templates match this page and search.</p>}
        <nav aria-label="Template catalog pages" className="mt-3 flex flex-wrap gap-2">
          {previous.length > 0 && <Button type="button" variant="outline" disabled={query.isFetching} onClick={() => { setSelected(null); setCursor(previous.at(-1)); setPrevious((old) => old.slice(0, -1)); }}>Previous templates</Button>}
          {!query.isError && !loading && query.data?.hasNext && <Button type="button" variant="outline" disabled={query.isFetching} onClick={() => { setSelected(null); setPrevious((old) => [...old, cursor]); setCursor(query.data.cursor); }}>Next templates</Button>}
        </nav>
      </section>
      <section ref={details} id="template-details" className="min-w-0">
        {selected ? <Tabs key={selected} defaultValue="current" className="min-w-0 gap-3">
          <Button type="button" variant="outline" size="sm" className="w-fit @[42rem]:hidden" onClick={() => {
            previousButton.current = selectedButton.current;
            setSelected(null);
          }}>Back to templates</Button>
          <TabsList aria-label="Template evidence" className="w-full">
            <TabsTrigger value="current" className="px-2">Current template</TabsTrigger>
            <TabsTrigger value="history" className="px-2">Revision history</TabsTrigger>
          </TabsList>
          <TabsContent value="current"><CurrentTemplate id={selected} scope={scope} canWrite={canManageTemplates} locked={locked} onEdit={edit} onDenied={onDenied} controller={controller} showReview={reviewTemplate === selected} onReview={() => setReviewTemplate(selected)} /></TabsContent>
          <TabsContent value="history"><TemplateHistory id={selected} scope={scope} canWrite={canManageTemplates} locked={locked} onCopy={copy} onDenied={onDenied} /></TabsContent>
        </Tabs> : <p className="hidden rounded-xl border border-dashed p-5 text-sm text-muted-foreground @[42rem]:block">Select a template to review its current content, availability and revision history.</p>}
      </section>
    </div>
  </div>{editor && <TemplateRevisionDialog key={editor.key} defaultNoteType={inferClinicalNoteTypeForRole(user?.role || user?.user_type)} open={editorOpen} source={editor.source} seedDraft={editor.seedDraft} proposed={editor.proposed} controller={controller} canWrite={canManageTemplates} onClose={() => { if (!controller.busy) setEditorOpen(false); }} />}</PageShell>;
}
function CatalogAccess(props) {
  const [denied, setDenied] = useState(false);
  if (denied) return <PageState variant="error" title="Template access unavailable" description="Your current template access could not be confirmed. The editor and copied content have been cleared." action={<Button type="button" onClick={() => setDenied(false)}>Check current access</Button>} />;
  return <Catalog {...props} onDenied={() => setDenied(true)} />;
}
export default function RustTemplateCatalogPage() {
  const access = useNoteAccess();
  if (!canReadNoteTemplateCatalog(access.user)) return <PageState variant="error" title="Template access unavailable" description="Clinical documentation and demographics access are required." />;
  return <CatalogAccess key={access.scope} {...access} />;
}
