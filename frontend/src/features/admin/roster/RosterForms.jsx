import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { dutyCategories, shiftTime, utcInstant } from './model';
import { rosterApi } from './api';
import { useRosterPage } from './queries';
import { RosterPageControls, RosterReadState } from './RosterControls';

const selectStyles = 'h-10 min-w-0 w-full rounded-lg border border-input bg-card px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

export function RosterSelect({ label, children, className, ...props }) {
  const id = useId();
  return <div className={cn('grid min-w-0 grid-cols-1 gap-2', className)}>
    <Label htmlFor={id}>{label}</Label>
    <select id={id} className={selectStyles} {...props}>{children}</select>
  </div>;
}

export function RosterPickerPage({ kind, departmentId, scope, term, selection, onSelect, onDenied, disabled }) {
  const isPractitioner = kind === 'practitioners';
  const label = isPractitioner ? 'Practitioner' : 'Duty type';
  const read = isPractitioner ? rosterApi.practitioners : rosterApi.dutyTypes;
  const page = useRosterPage({ scope, key: [isPractitioner ? 'practitioners' : 'duty-types', departmentId, hashQueryValue(term ?? '')], onDenied,
    request: (cursor, signal) => read(departmentId, { cursor, search: term || undefined }, signal) });
  const onPage = page.rows.some(row => row.id === selection?.id);
  const practitionerEmpty = term
    ? 'No eligible practitioners match this search. Clear the search to see all eligible practitioners.'
    : 'No eligible practitioners are available. Check that this facility has an active staff account with a practitioner profile.';
  return <div className="grid gap-2">
    <RosterReadState page={page} label={label.toLowerCase()} empty={isPractitioner ? practitionerEmpty : 'Add a duty type in Roster setup before scheduling shifts.'}>
      <RosterSelect label={label} value={onPage ? selection.id : ''} disabled={disabled}
        onChange={event => onSelect(page.rows.find(row => row.id === event.target.value) ?? null)}>
        <option value="">Select {label.toLowerCase()}</option>
        {page.rows.map(row => <option key={row.id} value={row.id}>{isPractitioner ? row.display_name : `${row.name} (${row.code})`}</option>)}
      </RosterSelect>
    </RosterReadState>
    {selection && !onPage && !page.error && !page.loading && <p className="text-sm">Selected {label.toLowerCase()} · {isPractitioner ? selection.display_name : selection.name}</p>}
    <RosterPageControls page={page} label={label} disabled={disabled} />
  </div>;
}

export function PractitionerPicker(props) {
  const id = useId();
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  return <div className="grid gap-2">
    <div className="grid gap-2">
      <Label htmlFor={id}>Search practitioners</Label>
      <div className="flex min-w-0 items-center gap-2">
        <Input id={id} value={search} maxLength={80} disabled={props.disabled} onChange={event => setSearch(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); setTerm(search.trim()); } }} />
        <Button type="button" variant="outline" disabled={props.disabled} onClick={() => setTerm(search.trim())}>Search</Button>
      </div>
    </div>
    <RosterPickerPage key={term} kind="practitioners" {...props} term={term} />
  </div>;
}

export function DutyTypeForm({ disabled, onReview }) {
  const codeId = useId();
  const nameId = useId();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('clinic');
  const body = { code: code.trim().toUpperCase(), name: name.trim(), category };
  const valid = /^[A-Z0-9_-]{1,40}$/.test(body.code) && Boolean(body.name);
  const submit = event => {
    event.preventDefault();
    if (!disabled && valid) onReview({ action: 'create_duty_type', body,
      onSaved: () => { setCode(''); setName(''); setCategory('clinic'); },
      evidence: <p>{body.name} · {body.code} · {dutyCategories[category]}</p> });
  };
  return <form className="grid gap-4 rounded-xl border p-4" onSubmit={submit}>
    <h2 className="font-heading text-lg font-medium">Add duty type</h2>
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] items-end gap-3">
      <div className="grid min-w-0 gap-2"><Label htmlFor={nameId}>Duty name</Label><Input id={nameId} value={name} maxLength={120} required disabled={disabled} onChange={event => setName(event.target.value)} /></div>
      <div className="grid min-w-0 gap-2"><Label htmlFor={codeId}>Duty code</Label><Input id={codeId} value={code} maxLength={40} required disabled={disabled} onChange={event => setCode(event.target.value)} /></div>
      <RosterSelect label="Category" value={category} disabled={disabled} onChange={event => setCategory(event.target.value)}>
        {Object.entries(dutyCategories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </RosterSelect>
    </div>
    <Button type="submit" className="justify-self-start" disabled={disabled || !valid}>Review new duty type</Button>
  </form>;
}

export function ShiftForm({ scope, departmentId, source, onReview, onDenied, disabled }) {
  const startId = useId();
  const endId = useId();
  const reasonId = useId();
  const [duty, setDuty] = useState(null);
  const [practitioner, setPractitioner] = useState(null);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [reason, setReason] = useState('');
  const startsAt = source?.starts_at ?? utcInstant(start);
  const endsAt = source?.ends_at ?? utcInstant(end);
  const dutyName = source?.duty_type_name ?? duty?.name;
  const duration = Date.parse(endsAt) - Date.parse(startsAt);
  const valid = practitioner && (source ? reason.trim() && source.practitioner_id !== practitioner.id
    : duty && startsAt && endsAt && duration > 0 && duration <= 26 * 60 * 60 * 1000);
  const submit = event => {
    event.preventDefault();
    if (!valid || disabled) return;
    const shift = { practitioner_id: practitioner.id };
    onReview({
      action: source ? 'override_entry' : 'create_entry',
      entryId: source?.id,
      body: source ? { ...shift, expected_version: source.version, reason: reason.trim() }
        : { ...shift, duty_type_id: duty.id, starts_at: startsAt, ends_at: endsAt },
      evidence: <dl className="grid gap-1 text-sm">
        <dt className="font-medium">Duty</dt><dd>{dutyName}</dd>
        <dt className="font-medium">Practitioner</dt><dd>{practitioner.display_name}</dd>
        <dt className="font-medium">Shift (UTC)</dt><dd>{shiftTime(startsAt)} to {shiftTime(endsAt)}</dd>
        {source && <><dt className="font-medium">Previous practitioner and reason</dt><dd>{source.practitioner_name} · {reason.trim()}</dd></>}
      </dl>,
    });
  };
  const picker = { departmentId, scope, onDenied, disabled };
  return <form className="grid min-w-0 grid-cols-1 gap-3 rounded-xl border p-4" onSubmit={submit}>
    <h2 className="font-heading text-lg font-medium">{source ? 'Change published coverage' : 'Add draft shift'}</h2>
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] items-start gap-3">
      {source ? <p className="text-sm">{source.duty_type_name} · {source.practitioner_name} · {shiftTime(source.starts_at)} to {shiftTime(source.ends_at)} UTC</p>
        : <RosterPickerPage {...picker} kind="dutyTypes" selection={duty} onSelect={setDuty} />}
      <PractitionerPicker {...picker} selection={practitioner} onSelect={setPractitioner} />
    </div>
    {source ? <div className="grid max-w-md gap-2"><Label htmlFor={reasonId}>Coverage change reason</Label><Input id={reasonId} value={reason} maxLength={255} required disabled={disabled} onChange={event => setReason(event.target.value)} /></div>
      : <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-3">
        <div className="grid min-w-0 gap-2"><Label htmlFor={startId}>Shift starts (UTC)</Label><Input id={startId} type="datetime-local" value={start} required disabled={disabled} onChange={event => setStart(event.target.value)} /></div>
        <div className="grid min-w-0 gap-2"><Label htmlFor={endId}>Shift ends (UTC)</Label><Input id={endId} type="datetime-local" value={end} required disabled={disabled} onChange={event => setEnd(event.target.value)} /></div>
        {startsAt && endsAt && (duration <= 0 || duration > 26 * 60 * 60 * 1000) && <p className="col-span-full text-sm">Choose an end time after the start and a shift of up to 26 hours.</p>}
      </div>}
    <Button type="submit" className="justify-self-start" disabled={disabled || !valid}>{source ? 'Review coverage change' : 'Review draft shift'}</Button>
  </form>;
}
