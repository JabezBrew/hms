import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useDebounce } from '@/hooks/use-debounce';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { billingCatalogMetadataApi } from '../api/billingCatalogMetadata';
import { billingCatalogMetadataKeys, useBillingCatalogCommand, useBillingCategories } from '../hooks/useBillingCatalogMetadata';

function CategoryChoice({ access, onChoose }) {
  const field = useId();
  const [search, setSearch] = useState('');
  const [cursor, setCursor] = useState(null);
  const debounced = useDebounce(search, 250);
  const query = useBillingCategories(access, { active: true, cursor, search: debounced.trim() });
  const searchPending = search.trim() !== debounced.trim();
  const current = !searchPending && query.isFetchedAfterMount && !query.isFetching && !query.isError ? query.data : null;
  const rows = current?.data ?? [];
  return (
    <div className="space-y-2">
      <Label htmlFor={field}>Find an active category</Label>
      <Input id={field} value={search} onChange={(event) => { setSearch(event.target.value); setCursor(null); }} />
      {query.isError && !searchPending ? <p role="alert">Category choices are unavailable.</p>
        : !current ? <p role="status">Loading categories…</p>
          : rows.length ? <ul className="max-h-52 space-y-1 overflow-y-auto">
            {rows.map((row) => <li key={row.id}>
              <Button type="button" variant="outline" className="h-auto min-h-9 w-full justify-start gap-2 whitespace-normal text-left"
                onClick={() => onChoose(row)}>{row.name}{row.description ? <span className="line-clamp-1 text-muted-foreground">{row.description}</span> : null}</Button>
            </li>)}
          </ul> : <p role="status">{debounced.trim() || cursor
            ? 'No active categories match on this page. Try another search.'
            : 'No active categories are available. Keep the current assignment or check the Categories tab.'}</p>}
      {cursor ? <Button type="button" variant="outline" size="sm" onClick={() => setCursor(null)}>First page</Button> : null}
      {current?.page?.has_next && current.page.next_cursor !== cursor ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setCursor(current.page.next_cursor)}>Next page</Button>
      ) : null}
    </div>
  );
}

function ChangeForm({ access, current, mode, command, reload }) {
  const field = useId();
  const service = mode === 'service';
  const isNew = mode === 'new-category';
  const [name, setName] = useState(current?.name ?? '');
  const [description, setDescription] = useState(current?.description ?? '');
  const [selection, setSelection] = useState({ action: 'retain' });
  const [choosing, setChoosing] = useState(false);
  const [review, setReview] = useState(null);
  const readyName = name === current?.name ? name : name.trim();
  const readyDescription = description === (current?.description ?? '') ? (current?.description ?? null) : (description.trim() || null);

  function prepare(event) {
    event.preventDefault();
    if (choosing || (!readyName && name !== current?.name)) return;
    const fields = { name: readyName, description: readyDescription };
    const target = current ? { id: current.id, expected_version: current.version } : {};
    const change = service
      ? { action: 'correct_service', ...target, ...fields, category: selection.action === 'assign'
        ? { action: 'assign', id: selection.id, expected_version: selection.expected_version } : selection }
      : { action: isNew ? 'create_category' : 'edit_category', ...target, ...fields };
    setReview({ client_request_id: crypto.randomUUID(), change });
  }

  const availability = review?.change.action === 'set_category_availability';
  if (review) return (
    <div className="space-y-3">
      <div aria-label="Reviewed catalog change" className="space-y-1 rounded-lg border bg-card p-3">
        <p className="font-medium">{review.change.name ?? current?.name}</p>
        {review.change.description ? <p className="whitespace-pre-wrap break-words text-sm">{review.change.description}</p> : null}
        {availability ? <p>{review.change.active ? 'Reactivate category' : 'Retire category'}</p> : null}
        {service && selection.action === 'assign' ? <p>Assign to {selection.name}</p> : null}
        {service && selection.action === 'clear' ? <p>Remove category assignment</p> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => { setReview(null); command.reset(); }}>Back to fields</Button>
        <Button type="button" disabled={Boolean(command.error)} onClick={() => command.publish(review)}>Save catalog change</Button>
        {command.error && <Button type="button" variant="outline" onClick={reload}>Reload current catalog record</Button>}
      </div>
    </div>
  );
  return (
    <form className="space-y-4" onSubmit={prepare}>
      {service ? <p className="text-sm text-muted-foreground">{current.code} · {current.service_kind}</p> : null}
      <div className="grid gap-2"><Label htmlFor={`${field}-name`}>Name</Label>
        <Input id={`${field}-name`} required={name !== current?.name || !current} maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="grid gap-2"><Label htmlFor={`${field}-description`}>Description</Label>
        <Textarea id={`${field}-description`} rows={3} maxLength={1000} value={description} onChange={(event) => setDescription(event.target.value)} />
      </div>
      {service ? (
        <fieldset className="min-w-0 space-y-2">
          <legend className="text-sm font-medium">Category</legend>
          {selection.action === 'assign' ? <p className="text-sm [overflow-wrap:anywhere]">{selection.name}</p> : null}
          {selection.action === 'clear' ? <p className="text-sm">Category will be removed.</p> : null}
          <div className="flex flex-wrap gap-2">
            {!choosing ? <Button type="button" variant="outline" size="sm" onClick={() => setChoosing(true)}>Choose a category</Button> : null}
            {current.category_id ? <Button type="button" variant="outline" size="sm"
              onClick={() => { setChoosing(false); setSelection({ action: 'clear' }); }}>Remove assignment</Button> : null}
            {choosing || selection.action !== 'retain' ? <Button type="button" variant="outline" size="sm"
              onClick={() => { setChoosing(false); setSelection({ action: 'retain' }); }}>Keep current assignment</Button> : null}
          </div>
          {choosing ? <CategoryChoice access={access} onChoose={(row) => {
            setSelection({ action: 'assign', id: row.id, expected_version: row.version, name: row.name });
            setChoosing(false);
          }} /> : null}
        </fieldset>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={choosing}>Review changes</Button>
        {!service && current ? <Button type="button" variant="outline" onClick={() => {
          setReview({ client_request_id: crypto.randomUUID(), change: {
            action: 'set_category_availability', id: current.id, expected_version: current.version, active: !current.active,
          } });
        }}>{current.active ? 'Retire category' : 'Reactivate category'}</Button> : null}
      </div>
    </form>
  );
}

export function BillingCatalogMetadataDialog({ access, target, onClose, onSaved, returnFocus }) {
  const command = useBillingCatalogCommand(access, onSaved);
  const detail = useQuery({
    queryKey: billingCatalogMetadataKeys.detail({ scope: access.scope, mode: target.mode, id: hashQueryValue(target.id) }),
    queryFn: ({ signal }) => billingCatalogMetadataApi.detail(target.mode, target.id, access.assertCurrent, signal),
    enabled: access.canWrite && Boolean(target.id),
    gcTime: 0,
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  });
  const current = detail.isFetchedAfterMount && !detail.isFetching && !detail.isError ? detail.data : null;
  const pending = command.phase === 'pending';
  const close = () => { if (!command.busy()) onClose(); };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-xl"
        onInteractOutside={(event) => { if (command.busy()) event.preventDefault(); }}
        onEscapeKeyDown={(event) => { if (command.busy()) event.preventDefault(); }}
        onCloseAutoFocus={(event) => { event.preventDefault(); returnFocus(); }}>
        <DialogHeader>
          <DialogTitle>{target.mode === 'service' ? 'Edit service' : target.id ? 'Edit category' : 'New category'}</DialogTitle>
          {current ? <DialogDescription>{current.name}</DialogDescription> : <DialogDescription className="sr-only">Billing catalog details</DialogDescription>}
        </DialogHeader>
        {command.error ? <p role="alert">{command.error}</p> : null}
        {pending ? <p role="status">Saving catalog change…</p>
          : command.phase === 'saved' ? <p role="status">Catalog change saved.</p>
            : command.phase === 'unknown' ? null
              : detail.isError ? <p role="alert">This catalog record is unavailable.</p>
                : target.id && !current ? <p role="status">Loading catalog record…</p>
                  : <ChangeForm key={detail.dataUpdatedAt} access={access} mode={target.mode} current={current} command={command}
                    reload={() => { command.reset(); if (target.id) void detail.refetch(); }} />}
        <DialogFooter><Button type="button" variant="outline" disabled={pending} onClick={close}>{command.phase === 'saved' ? 'Done' : 'Close'}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
