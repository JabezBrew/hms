import { useLayoutEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { InventorySearchFeedback } from './InventorySearchFeedback';

export function InventoryFilter({ id, label, all, value, options, onChange, disabled }) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value || 'all'} onValueChange={next => onChange(next === 'all' ? '' : next)} disabled={disabled}>
        <SelectTrigger id={id} className="w-full min-w-0"><SelectValue /></SelectTrigger>
        <SelectContent><SelectGroup>
          <SelectItem value="all">{all}</SelectItem>
          {Object.entries(options).map(([key, text]) => <SelectItem key={key} value={key}>{text}</SelectItem>)}
        </SelectGroup></SelectContent>
      </Select>
    </div>
  );
}

export function InventoryDirectorySearch({ section, label, searchId = section + '-search', all, state, onChange, disabled, resetKey, children }) {
  const applied = typeof state.search === 'string' ? state.search : '';
  const [search, setSearch] = useState(applied);
  const [error, setError] = useState(null);
  // Status-only changes keep the draft and focused input. External navigation
  // and scope changes replace it with the search currently applied.
  useLayoutEffect(() => {
    setSearch(applied);
    setError(null);
  }, [applied, resetKey]);

  function submit(event) {
    event.preventDefault();
    const value = search.trim();
    if (new TextEncoder().encode(value).length > 160) {
      setError('Use a search of up to 160 UTF-8 bytes.');
      return;
    }
    setError(null);
    setSearch(value);
    onChange({ ...state, search: value });
  }

  return (
    <div className="@container/directory min-w-0">
      <div className={children
        ? 'grid min-w-0 items-end gap-3 @[56rem]/directory:grid-cols-[minmax(0,1fr)_auto]'
        : 'grid min-w-0 items-end gap-3 @xs/directory:grid-cols-[minmax(0,1fr)_auto] @xl/directory:grid-cols-[minmax(0,1fr)_10rem_auto]'}>
        <form onSubmit={submit} className={children ? 'grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3' : 'contents'}>
          <div className={children ? 'grid min-w-0 gap-1.5' : 'col-span-full grid min-w-0 gap-1.5 @xl/directory:col-span-1'}>
            <Label htmlFor={searchId} className="leading-normal">{label}</Label>
            <Input id={searchId} value={search} onChange={event => { setSearch(event.target.value); setError(null); }}
              disabled={disabled} autoComplete="off" />
          </div>
          {!children && <InventoryFilter id={section + '-status'} label="Status" all={all}
            value={state.status} options={{ active: 'Active', retired: 'Retired' }}
            onChange={status => onChange({ ...state, status })} disabled={disabled} />}
          <Button type="submit" variant="outline" disabled={disabled} aria-label={'Search ' + section}>Search</Button>
        </form>
        {children}
        <InventorySearchFeedback draft={search} applied={applied} error={error} />
      </div>
    </div>
  );
}

export function InventoryDirectoryPagination({ page, hasNext, onPrevious, onNext, busy, label, pageSizeLabel = 'Up to 25 records' }) {
  if (page === 0 && !hasNext) return null;
  return (
    <nav aria-label={label} className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <p className="text-muted-foreground">Page {page + 1} · {pageSizeLabel}</p>
      <div className="flex gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy || page === 0} onClick={onPrevious}>Previous</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy || !hasNext} onClick={onNext}>Next</Button>
      </div>
    </nav>
  );
}
