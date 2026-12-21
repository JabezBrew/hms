import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { rosterApi } from './api';
import { RosterPageControls, RosterReadState } from './RosterControls';
import { PractitionerPicker, RosterPickerPage, RosterSelect } from './RosterForms';
import { initialRosterDays, rosterWindow, shiftTime } from './model';
import { isRosterDenial, useRosterPage } from './queries';

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const date = value => /^\d{4}-\d{2}-\d{2}$/.test(value);

function Field({ label, children, ...props }) {
  const id = useId();
  return <div className="grid min-w-0 gap-2"><Label htmlFor={id}>{label}</Label><Input id={id} {...props} />{children}</div>;
}

function useTeams({ departmentId, scope, onDenied }) {
  return useRosterPage({ scope, key: ['teams', departmentId], onDenied,
    request: (cursor, signal) => rosterApi.teams(departmentId, { cursor }, signal) });
}

function TeamSelect({ page, selected, onChange, disabled, allowDepartment = false }) {
  return <div className="grid gap-2">
    <RosterSelect label={allowDepartment ? 'Membership team' : 'Team to schedule'}
      value={page.rows.some(row => row.id === selected?.id) ? selected.id : ''}
      disabled={disabled || page.loading || page.error}
      onChange={event => onChange(page.rows.find(row => row.id === event.target.value) ?? null)}>
      <option value="">{allowDepartment ? 'Department without a team' : 'Select team'}</option>
      {page.rows.map(row => <option key={row.id} value={row.id}>{row.name} ({row.code})</option>)}
    </RosterSelect>
    {selected && !page.rows.some(row => row.id === selected.id) && <p className="text-sm">Selected team · {selected.name}</p>}
    {page.error && <p role="status">Teams could not be loaded.</p>}
    <RosterPageControls page={page} label="Teams" disabled={disabled} />
  </div>;
}

function TeamForm({ disabled, onReview }) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const body = { name: name.trim(), code: code.trim().toUpperCase() };
  const valid = body.name && /^[A-Z0-9_-]{1,40}$/.test(body.code);
  return <form className="grid max-w-lg gap-3" onSubmit={event => {
    event.preventDefault();
    if (!disabled && valid) onReview({ action: 'create_team', body,
      onSaved: () => { setName(''); setCode(''); }, evidence: <p>{body.name} · {body.code}</p> });
  }}>
    <h3 className="font-semibold">Add team</h3>
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3">
      <Field label="Team name" value={name} disabled={disabled} required maxLength={120} onChange={event => setName(event.target.value)} />
      <Field label="Team code" value={code} disabled={disabled} required maxLength={40} onChange={event => setCode(event.target.value)} />
    </div>
    <Button type="submit" className="justify-self-start" disabled={disabled || !valid}>Review new team</Button>
  </form>;
}

function MembershipForm({ page, disabled, onReview, ...picker }) {
  const [team, setTeam] = useState(null);
  const [practitioner, setPractitioner] = useState(null);
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');
  const valid = practitioner && date(from) && (!through || date(through) && through >= from);
  return <form className="grid max-w-lg gap-3" onSubmit={event => {
    event.preventDefault();
    if (disabled || !valid) return;
    onReview({ action: 'add_membership',
      body: { team_id: team?.id ?? null, practitioner_id: practitioner.id, effective_from: from, effective_through: through || null },
      evidence: <p>{practitioner.display_name} · {team?.name ?? 'Department'} · {from} through {through || 'ongoing'}</p> });
  }}>
    <h3 className="font-semibold">Add membership</h3>
    <TeamSelect page={page} selected={team} onChange={setTeam} disabled={disabled} allowDepartment />
    <PractitionerPicker {...picker} disabled={disabled} selection={practitioner} onSelect={setPractitioner} />
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3">
      <Field label="Effective from" type="date" value={from} disabled={disabled} required onChange={event => setFrom(event.target.value)} />
      <Field label="Effective through" type="date" value={through} disabled={disabled} min={from || undefined} onChange={event => setThrough(event.target.value)} />
    </div>
    <Button type="submit" className="justify-self-start" disabled={disabled || !valid}>Review membership</Button>
  </form>;
}

function MembershipList({ scope, departmentId, onDenied, onReview, disabled }) {
  const page = useRosterPage({ scope, key: ['memberships', departmentId], onDenied,
    request: (cursor, signal) => rosterApi.memberships(departmentId, { cursor }, signal) });
  const [selection, setSelection] = useState(null);
  const [through, setThrough] = useState('');
  const selected = page.rows.find(row => row.id === selection);
  return <div className="grid gap-3">
    <h3 className="font-semibold">Recorded memberships</h3>
    <RosterReadState page={page} label="memberships" empty="No memberships have been recorded.">
      <ul className="grid gap-2">
        {page.rows.map(row => <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2">
          <span>{row.practitioner_name} · {row.effective_from} through {row.effective_through ?? 'ongoing'}</span>
          <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => { setSelection(row.id); setThrough(''); }}>End membership</Button>
        </li>)}
      </ul>
    </RosterReadState>
    <RosterPageControls page={page} label="Membership" disabled={disabled} />
    {selected && <form className="grid max-w-lg gap-3" onSubmit={event => {
      event.preventDefault();
      if (disabled || !date(through) || through < selected.effective_from || selected.effective_through && through >= selected.effective_through) return;
      onReview({ action: 'end_membership', entryId: selected.id,
        body: { expected_version: selected.version, effective_through: through },
        evidence: <p>{selected.practitioner_name} · Last effective date {through}</p> });
    }}>
      <Field label={`Last effective date for ${selected.practitioner_name}`} type="date" required min={selected.effective_from}
        value={through} disabled={disabled} onChange={event => setThrough(event.target.value)} />
      <Button type="submit" className="justify-self-start" disabled={disabled || !through}>Review membership end</Button>
    </form>}
  </div>;
}

function TeamSetupContents(props) {
  const page = useTeams(props);
  return <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,24rem),1fr))] items-start gap-5 px-4 pb-4 [overflow-wrap:anywhere]">
    <div className="grid min-w-0 grid-cols-1 gap-4">
      <RosterReadState page={page} label="teams" empty="No teams have been named.">
        <ul className="grid gap-1">{page.rows.map(team => <li key={team.id}>{team.name} · {team.code}</li>)}</ul>
      </RosterReadState>
      <TeamForm {...props} />
    </div>
    <div className="grid min-w-0 grid-cols-1 gap-4">
      <MembershipForm {...props} page={page} />
      <MembershipList {...props} />
    </div>
  </div>;
}

export function RosterTeamSetup(props) {
  const [open, setOpen] = useState(false);
  return <details className="rounded-xl border" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer rounded-xl p-4 font-medium focus-visible:ring-2 focus-visible:ring-ring">Teams and effective membership</summary>
    {open && <TeamSetupContents {...props} />}
  </details>;
}

function TeamPlanEvidence({ result }) {
  return <div className="grid gap-3">
    {result.skipped.length > 0 && <p>Existing duties skipped ({result.skipped.length})</p>}
    {!result.slots.length && <p>No draft shifts can be added for this plan.</p>}
    {result.slots.length > 0 && <ul className="grid gap-2">{result.slots.map(slot => <li key={`${slot.duty_type_id}:${slot.roster_date}`} className="rounded-md border p-2">
      <p className="font-medium">{slot.roster_date} · {slot.duty_type_name} · {slot.team_name}</p>
      <p>{shiftTime(slot.starts_at)} to {shiftTime(slot.ends_at)} UTC</p>
      <p>{slot.members.map(member => member.practitioner_name).join(', ')}</p>
    </li>)}</ul>}
  </div>;
}

function TeamPlanContents({ departmentId, scope, onDenied, onReview, disabled }) {
  const areaId = useId();
  const current = useScopedNotifications(scope);
  const request = useRef(null);
  const [mode, setMode] = useState('sequential');
  const [team, setTeam] = useState(null);
  const [sequence, setSequence] = useState([]);
  const [weekday, setWeekday] = useState('0');
  const [byDay, setByDay] = useState({});
  const [duty, setDuty] = useState(null);
  const [[from, through], setDays] = useState(initialRosterDays);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [offset, setOffset] = useState('');
  const [csv, setCsv] = useState('');
  const [skip, setSkip] = useState(true);
  const [state, setState] = useState({});
  const page = useTeams({ departmentId, scope, onDenied });
  const isCsv = mode === 'csv';
  const utcOffset = Number(offset);
  const hours = start && end ? { starts_local: `${start}:00`, ends_local: `${end}:00`, is_24_hour: start === end } : null;
  const rotation = mode === 'sequential'
    ? { rule: 'sequential', team_ids: sequence.map(row => row.id), weekdays: [] }
    : { rule: 'fixed_weekly', assignments: Object.entries(byDay).map(([day, row]) => ({ weekday: Number(day), team_id: row.id })) };
  const plan = isCsv ? { kind: 'csv', csv, utc_offset_minutes: utcOffset, duty_hours: duty && hours ? [{ duty_type_id: duty.id, hours }] : [], skip_existing: skip }
    : { kind: 'rotation', duty_type_id: duty?.id, from, through, utc_offset_minutes: utcOffset, hours, rotation };
  const valid = offset.trim() && Number.isInteger(utcOffset) && Math.abs(utcOffset) <= 840
    && (isCsv ? csv.trim() && (!duty && !hours || duty && hours) : duty && hours && rosterWindow(from, through)
      && (mode === 'sequential' ? sequence.length : Object.keys(byDay).length));
  const planKey = JSON.stringify(plan);
  const planPreview = state.planKey === planKey ? state.result : null;
  const busy = disabled || state.busy;
  useLayoutEffect(() => () => request.current?.abort(), []);
  const preview = async event => {
    event.preventDefault();
    if (busy || !valid || request.current) return;
    const lease = current();
    if (!lease.isCurrent()) return;
    const attempt = new AbortController();
    request.current = attempt;
    setState({ busy: true });
    const live = () => lease.isCurrent() && !attempt.signal.aborted;
    try {
      const result = await rosterApi.previewTeamPlan(departmentId, plan, attempt.signal);
      if (live()) setState({ planKey, result });
    } catch (error) {
      if (!live()) return;
      if (isRosterDenial(error)) onDenied();
      else setState({ error: 'The plan could not be previewed. Check the teams, effective memberships, dates, duty codes, and shift times.' });
    } finally {
      if (request.current === attempt) request.current = null;
    }
  };
  const selectTeam = () => {
    if (!team || isCsv) return;
    if (mode === 'fixed_weekly') setByDay(old => ({ ...old, [weekday]: team }));
    else setSequence(old => old.some(row => row.id === team.id) ? old : [...old, team]);
    setTeam(null);
  };
  return <form className="grid min-w-0 grid-cols-1 gap-3 px-4 pb-4 [overflow-wrap:anywhere]" onSubmit={preview}>
    <RosterSelect label="Plan source" value={mode} disabled={busy} onChange={event => setMode(event.target.value)}>
      <option value="sequential">Sequential team rotation</option><option value="fixed_weekly">Fixed weekly team rotation</option><option value="csv">Roster CSV</option>
    </RosterSelect>
    <Field label="UTC offset in minutes for all local shift times" type="number" min={-840} max={840} required
      value={offset} disabled={busy} onChange={event => setOffset(event.target.value)} />
    {!isCsv && <>
      <div className="grid max-w-lg grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3">
        <Field label="First roster date" type="date" value={from} required disabled={busy} onChange={event => setDays([event.target.value, through])} />
        <Field label="Last roster date" type="date" value={through} required disabled={busy} onChange={event => setDays([from, event.target.value])} />
      </div>
      <TeamSelect page={page} selected={team} onChange={setTeam} disabled={busy} />
      {mode === 'fixed_weekly' && <RosterSelect label="Weekday" value={weekday} disabled={busy} onChange={event => setWeekday(event.target.value)}>
        {weekdays.map((day, index) => <option value={index} key={day}>{day}</option>)}
      </RosterSelect>}
      <Button type="button" variant="outline" className="justify-self-start" onClick={selectTeam} disabled={busy || !team}>Add team to rotation</Button>
      {mode === 'sequential' && <ol className="grid gap-2">{sequence.map(row => <li key={row.id} className="flex items-center gap-2">{row.name}<Button type="button" variant="ghost" disabled={busy} onClick={() => setSequence(items => items.filter(item => item.id !== row.id))}>Remove</Button></li>)}</ol>}
      {mode === 'fixed_weekly' && <ul className="grid gap-2">{Object.entries(byDay).map(([day, row]) => <li key={day}>{weekdays[day]} · {row.name}<Button type="button" variant="ghost" disabled={busy} onClick={() => setByDay(old => Object.fromEntries(Object.entries(old).filter(([key]) => key !== day)))}>Remove</Button></li>)}</ul>}
    </>}
    {isCsv && <div className="grid gap-2">
      <Label htmlFor={areaId}>Roster CSV</Label>
      <p className="text-sm text-muted-foreground">Use date, duty_type_code, team_code and optional start_time and end_time columns. Provide both times or a default for the duty type.</p>
      <Textarea id={areaId} required maxLength={16384} value={csv} disabled={busy} onChange={event => setCsv(event.target.value)} />
      <label className="flex items-center gap-2"><input type="checkbox" checked={skip} disabled={busy} onChange={event => setSkip(event.target.checked)} />Skip existing duties</label>
    </div>}
    <RosterPickerPage kind="dutyTypes" {...{ scope, departmentId, onDenied }} selection={duty} onSelect={setDuty} disabled={busy} />
    <div className="grid max-w-lg grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3">
      <Field label={isCsv ? 'Default local start' : 'Local start'} type="time" value={start} disabled={busy} onChange={event => setStart(event.target.value)} />
      <Field label={isCsv ? 'Default local end' : 'Local end'} type="time" value={end} disabled={busy} onChange={event => setEnd(event.target.value)} />
    </div>
    {hours?.is_24_hour && <p role="status">These times define a 24-hour shift.</p>}
    <Button type="submit" variant="outline" className="justify-self-start" disabled={busy || !valid}>Preview draft plan</Button>
    {state.error && <p role="alert">{state.error}</p>}
    {planPreview && <div className="grid gap-3">
      <TeamPlanEvidence result={planPreview} />
      <Button type="button" className="justify-self-start" disabled={busy || !planPreview.slots.length}
        onClick={() => onReview({ action: 'apply_team_plan', body: { plan, reviewed: planPreview }, evidence: <TeamPlanEvidence result={planPreview} /> })}>Review draft creation</Button>
    </div>}
  </form>;
}

export function RosterTeamPlanner(props) {
  const [open, setOpen] = useState(false);
  return <details className="rounded-xl border" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer rounded-xl p-4 font-medium focus-visible:ring-2 focus-visible:ring-ring">Plan team shifts or import a roster</summary>
    {open && <TeamPlanContents {...props} />}
  </details>;
}
