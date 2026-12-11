import { useEffect, useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { keyWith } from '@/shared/lib/queryKeys';
import { getClinicHandoffOptions } from '../api/clinicHandoff';

export function TriageChoiceSelect({ label, value, onChange, items, disabled }) {
  const id = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange} disabled={disabled || !items.length}>
        <SelectTrigger id={id} className="w-full"><SelectValue placeholder={`Select ${label.toLowerCase()}`} /></SelectTrigger>
        <SelectContent>
          {items.map((item) => <SelectItem key={item.id} value={item.id}>{item.label ?? item.name}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

export function TriageClinicChoice({ label, kind, scope, choice, onChange, disabled }) {
  const [cursors, setCursors] = useState([null]);
  const cursor = cursors.at(-1);
  const query = useQuery({
    queryKey: keyWith('triage-handoff-options', scope, kind, cursor),
    queryFn: ({ signal }) => getClinicHandoffOptions(kind, cursor, signal),
    retry: false,
    gcTime: 0,
  });
  const current = query.isSuccess && !query.isFetching ? query.data : null;
  const options = current?.data ?? [];
  const move = (next) => { onChange(null); setCursors(next); };
  useEffect(() => {
    if (query.isError && choice) onChange(null);
  }, [query.isError, choice, onChange]);

  return (
    <div className="space-y-2">
      <TriageChoiceSelect label={label} value={options.some((option) => option.id === choice?.id) ? choice.id : ''}
        onChange={(id) => onChange(options.find((option) => option.id === id) ?? null)} items={options} disabled={disabled} />
      {query.isFetching && <p role="status" className="text-sm text-muted-foreground">Loading {kind}…</p>}
      {query.isError && <p role="alert" className="text-sm">{label} choices could not be loaded. <Button type="button" size="sm" variant="outline" onClick={() => { onChange(null); query.refetch(); }}>Retry</Button></p>}
      {current && !options.length && <p className="text-sm text-muted-foreground">No active {kind} on this page.</p>}
      {(cursors.length > 1 || current?.nextCursor) && (
        <nav aria-label={`${label} pages`} className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={disabled || query.isFetching || cursors.length === 1} onClick={() => move(cursors.slice(0, -1))}>Previous {kind}</Button>
          <Button type="button" size="sm" variant="outline" disabled={disabled || !current?.nextCursor} onClick={() => move([...cursors, current.nextCursor])}>Next {kind}</Button>
        </nav>
      )}
    </div>
  );
}
