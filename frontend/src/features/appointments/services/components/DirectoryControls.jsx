import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
export function DirectoryFilters({ state, onChange, disabled }) {
  const [search, setSearch] = useState(''), [error, setError] = useState(null);
  const submit = event => { event.preventDefault(); const value = search.trim(); if (new TextEncoder().encode(value).length > 160) { setError('Use a search of up to 160 UTF-8 bytes.'); return; } setError(null); onChange({ ...state, search: value }); };
  const pending = search.trim() !== state.search;
  return (
    <form onSubmit={submit} className="grid grid-cols-1 items-end gap-3 @xs:grid-cols-2 @2xl:grid-cols-[minmax(0,1fr)_10rem_auto]">
      <div className="grid min-w-0 gap-2 @xs:col-span-2 @2xl:col-span-1">
        <Label htmlFor="service-search" className="leading-normal">Find a service by name or code</Label>
        <Input
          id="service-search"
          type="search"
          value={search}
          onChange={event => { setSearch(event.target.value); setError(null); }}
          disabled={disabled}
          autoComplete="off"
          aria-invalid={Boolean(error)}
          aria-describedby={error || pending ? 'service-search-feedback' : undefined}
        />
      </div>
      <div className="grid min-w-0 gap-2">
        <Label htmlFor="service-status">Status</Label>
        <Select value={state.status || 'all'} onValueChange={status => onChange({ ...state, status: status === 'all' ? '' : status })} disabled={disabled}>
          <SelectTrigger id="service-status" className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="all">All services</SelectItem>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="retired">Retired</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
      <Button type="submit" variant="outline" className="w-full @2xl:w-auto" disabled={disabled}>Search services</Button>
      {error ? (
        <p id="service-search-feedback" role="alert" className="col-span-full text-sm text-destructive">{error}</p>
      ) : pending && (
        <p id="service-search-feedback" role="status" className="col-span-full text-sm text-muted-foreground">
          Search changes are pending. Press Enter or choose Search services to apply them.
        </p>
      )}
    </form>
  );
}
export function DirectoryPagination({ page, hasNext, onPrevious, onNext, busy }) {
  return <nav aria-label="Bookable service pages" className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-muted-foreground">Page {page + 1} · Up to 25 services</p><div className="flex gap-2"><Button type="button" variant="outline" disabled={busy || page === 0} onClick={onPrevious}>Previous</Button><Button type="button" variant="outline" disabled={busy || !hasNext} onClick={onNext}>Next</Button></div></nav>;
}
