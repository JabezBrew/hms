import { useCallback, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '@/lib/auth';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { getWriteUncertaintySnapshot, subscribeWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { authorizationScope } from '@/shared/lib/authorizationScope';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { hasRosterFeature, rosterPaths } from './access';
import { rosterApi } from './api';
import { RosterCommandDialog, RosterRecovery } from './RosterCommandDialog';
import { DutyTypeTable, RosterPageControls, RosterReadState, RosterTable } from './RosterControls';
import { DutyTypeForm, RosterSelect, ShiftForm } from './RosterForms';
import { initialRosterDays, rosterWindow, utcField, utcInstant, validRosterId } from './model';
import { useRosterPage } from './queries';
import { RosterTeamPlanner, RosterTeamSetup } from './RosterTeamPlanning';
import { TeamDraftCancellation } from './TeamDraftCancellation';
import { TeamCoverageAmendment } from './TeamCoverageAmendment';

const titles = { duty: 'Duty roster', setup: 'Roster setup', builder: 'Roster builder' };

function RosterLinks({ mode, unit, scope, cursors }) {
  const destinations = mode === 'duty'
    ? (unit?.can_manage ? ['builder', 'setup'] : [])
    : ['duty', mode === 'setup' ? 'builder' : 'setup'];
  return <div className="flex flex-wrap gap-2">
    {destinations.map(target => <Button asChild key={target} variant="outline">
      <Link to={rosterPaths[target]} state={unit ? { roster: {
        scope, departmentId: unit.id,
        // Only the builder and setup share the same department list audience.
        cursors: target !== 'duty' && mode !== 'duty' ? cursors : undefined,
      } } : null}>{titles[target]}</Link>
    </Button>)}
  </div>;
}

function OnDutyPage({ departmentId, at, scope, onDenied }) {
  const page = useRosterPage({ scope, key: ['on-duty', departmentId, at], onDenied,
    request: (cursor, signal) => rosterApi.onDuty(departmentId, { cursor, at }, signal) });
  return <div className="grid min-w-0 grid-cols-1 gap-3">
    <RosterReadState page={page} label="published duty" empty="No published shifts cover this time.">
      <RosterTable rows={page.rows} label="Published shifts on duty" />
    </RosterReadState>
    <RosterPageControls page={page} label="Published duty" />
  </div>;
}

function PublishedDuty(props) {
  const id = useId();
  const [field, setField] = useState(utcField);
  const [view, setView] = useState(() => ({ at: new Date().toISOString(), current: true }));
  return <div className="grid min-w-0 grid-cols-1 gap-4">
    <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
      event.preventDefault();
      const at = utcInstant(field);
      if (at) setView({ at, current: false });
    }}>
      <div className="grid min-w-0 gap-2"><Label htmlFor={id}>On duty at (UTC)</Label><Input
        id={id} type="datetime-local" required value={field} onChange={event => setField(event.target.value)} /></div>
      <Button type="submit" disabled={!utcInstant(field)}>Show published duty</Button>
      <Button type="button" variant="outline" onClick={() => setView({ at: new Date().toISOString(), current: true })}>Show current duty</Button>
    </form>
    {(view.current || view.at === utcInstant(field)) && <OnDutyPage key={view.at} {...props} at={view.at} />}
  </div>;
}

function Setup({ departmentId, scope, onReview, onDenied, disabled }) {
  const page = useRosterPage({ scope, key: ['duty-types', departmentId], onDenied,
    request: (cursor, signal) => rosterApi.dutyTypes(departmentId, { cursor }, signal) });
  return <div className="grid min-w-0 grid-cols-1 gap-4">
    <RosterReadState page={page} label="duty types" empty="No duty types have been configured."><DutyTypeTable rows={page.rows} /></RosterReadState>
    <RosterPageControls page={page} label="Duty type" />
    <DutyTypeForm disabled={disabled || page.loading || page.error} onReview={onReview} />
  </div>;
}

function BuilderPage({ departmentId, scope, window, onReview, onDenied, disabled }) {
  const page = useRosterPage({ scope, key: ['entries', departmentId, window.from, window.to], onDenied,
    request: (cursor, signal) => rosterApi.entries(departmentId, { ...window, cursor }, signal) });
  const [drafts, setDrafts] = useState([]);
  const [overrideId, setOverrideId] = useState(null);
  const [cancelGroup, setCancelGroup] = useState(null);
  const [amendGroup, setAmendGroup] = useState(null);
  const chosen = drafts;
  const override = page.rows.find(row => row.id === overrideId && row.status === 'published');
  const toggle = (row, checked) => setDrafts(old => checked ? [...old.filter(value => value.id !== row.id), row] : old.filter(value => value.id !== row.id));
  const editPage = step => () => { setOverrideId(null); setCancelGroup(null); setAmendGroup(null); step(); };
  const publish = () => {
    if (disabled || !chosen.length || chosen.length > 100) return;
    onReview({ action: 'publish', body: { entries: chosen.map(({ id, version }) => ({ id, version })) },
      evidence: <><p>Publish the selected shifts to the duty roster.</p><RosterTable rows={chosen} label="Draft shifts to publish" /></> });
  };
  const action = row => row.status === 'draft'
    ? <div className="flex flex-wrap items-center gap-2">
      <Checkbox checked={chosen.some(draft => draft.id === row.id)} disabled={disabled} aria-label={`Select ${row.practitioner_name} for publication`} onCheckedChange={checked => toggle(row, checked === true)} />
      {row.team_shift && <Button type="button" size="sm" variant="outline" disabled={disabled}
        onClick={() => { setCancelGroup(row.team_shift.id); setOverrideId(null); setAmendGroup(null); }}>Cancel team draft</Button>}
    </div>
    : row.team_shift ? <Button type="button" size="sm" variant="outline" disabled={disabled}
      onClick={() => { setAmendGroup(row.team_shift.id); setCancelGroup(null); setOverrideId(null); }}>Amend team coverage</Button>
      : <Button type="button" variant="outline" size="sm" disabled={disabled}
        onClick={() => { setOverrideId(row.id); setCancelGroup(null); setAmendGroup(null); setDrafts([]); }}>Change coverage</Button>;
  return <div className="grid min-w-0 grid-cols-1 gap-4">
    <RosterReadState page={page} label="roster shifts" empty="No shifts match this period. Add a draft shift below to start planning.">
      <RosterTable rows={page.rows} label="Roster shifts" showStatus renderAction={action} />
    </RosterReadState>
    <div className="flex flex-wrap items-center gap-3">
      <RosterPageControls page={{ ...page, previous: editPage(page.previous), next: editPage(page.next) }} label="Roster" />
      <Button type="button" onClick={publish} disabled={disabled || !chosen.length || chosen.length > 100}>Review publication ({chosen.length})</Button>
      {chosen.length > 0 && <Button type="button" variant="outline" disabled={disabled} onClick={() => setDrafts([])}>Clear choices</Button>}
      {override && <Button type="button" variant="outline" onClick={() => setOverrideId(null)} disabled={disabled}>Add a different shift</Button>}
    </div>
    {cancelGroup && <TeamDraftCancellation key={cancelGroup} {...{ scope, departmentId, onDenied, disabled }}
      teamShiftId={cancelGroup} onClose={() => setCancelGroup(null)} onReview={command => {
        setDrafts(old => old.filter(row => row.team_shift?.id !== cancelGroup));
        onReview(command);
        setCancelGroup(null);
      }} />}
    {amendGroup && <TeamCoverageAmendment key={amendGroup} {...{ scope, departmentId, onDenied, disabled }}
      teamShiftId={amendGroup} onClose={() => setAmendGroup(null)} onReview={command => {
        onReview(command);
        setAmendGroup(null);
      }} />}
    {!cancelGroup && !amendGroup && !page.loading && !page.error && <ShiftForm key={override?.id ?? 'new'} {...{ departmentId, scope, onReview, onDenied, disabled }} source={override} />}
  </div>;
}

function Builder(props) {
  const fromId = useId();
  const throughId = useId();
  const [[from, through], setDays] = useState(initialRosterDays);
  const [window, setWindow] = useState(() => rosterWindow(from, through));
  const current = rosterWindow(from, through);
  return <div className="grid min-w-0 grid-cols-1 gap-4">
    <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); if (current) setWindow(current); }}>
      <div className="grid min-w-0 gap-2"><Label htmlFor={fromId}>From date (UTC)</Label><Input id={fromId} type="date" value={from} required disabled={props.disabled} onChange={event => setDays([event.target.value, through])} /></div>
      <div className="grid min-w-0 gap-2"><Label htmlFor={throughId}>Through date (UTC)</Label><Input id={throughId} type="date" value={through} required disabled={props.disabled} onChange={event => setDays([from, event.target.value])} /></div>
      <Button type="submit" variant="outline" disabled={props.disabled || !current}>Show roster shifts</Button>
      {!current && <p className="text-sm text-muted-foreground">Choose a period of up to 31 days.</p>}
    </form>
    {current?.from === window.from && current?.to === window.to && <BuilderPage key={`${window.from}-${window.to}`} {...props} window={window} />}
  </div>;
}

function DepartmentRoster({ mode, unit, scope, writable, onDenied }) {
  const barrier = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const [command, setCommand] = useState(null);
  const returnFocus = useRef(null);
  const section = useRef(null);
  const onReview = next => {
    returnFocus.current = document.activeElement;
    setCommand({ ...next, departmentId: unit.id, departmentName: unit.name,
      body: { ...next.body, client_request_id: crypto.randomUUID() } });
  };
  const restoreFocus = () => {
    const trigger = returnFocus.current;
    if (trigger instanceof HTMLElement && trigger.isConnected && !trigger.matches(':disabled')) trigger.focus();
    else section.current?.focus();
  };
  const managing = mode !== 'duty';
  const hasPendingWrites = barrier.entries.length > 0;
  const locked = barrier.unavailable || hasPendingWrites;
  const mayRetry = writable && unit.can_manage && !barrier.unavailable;
  const canWrite = mayRetry && !hasPendingWrites;
  const canRecover = !command && !barrier.unavailable && hasPendingWrites;
  const view = { departmentId: unit.id, scope, onDenied, onReview, disabled: !canWrite || Boolean(command) };
  return <section ref={section} aria-label={`${unit.name} roster`} tabIndex={-1} className="grid min-w-0 grid-cols-1 gap-4">
    {managing && <RosterWriteStatus {...{ writable, locked, canRecover, scope, onDenied }} departmentId={unit.id} />}
    {mode === 'duty' ? <PublishedDuty {...view} /> : mode === 'setup' ? <>
      <Setup {...view} /><RosterTeamSetup {...view} />
    </> : <>
      <Builder {...view} /><RosterTeamPlanner {...view} />
    </>}
    {command && <RosterCommandDialog {...{ scope, command, canWrite, onDenied, restoreFocus, mayRetry }} onClose={() => setCommand(null)} />}
  </section>;
}

function RosterWriteStatus({ writable, locked, canRecover, scope, onDenied, departmentId }) {
  return <>
    {!writable && <p role="status">Roster management is read-only on this connection.</p>}
    {locked && <p role="status">Resolve the pending write review before changing the roster.</p>}
    {canRecover && <RosterRecovery {...{ scope, onDenied, departmentId }} />}
  </>;
}

function Units({ scope, mode, writable, onDenied }) {
  const { state } = useLocation();
  const hint = state?.roster;
  const initial = hint?.scope === scope && validRosterId(hint.departmentId) ? hint : null;
  const [choice, setChoice] = useState(initial?.departmentId ?? '');
  const [selected, setSelected] = useState(initial?.departmentId ?? '');
  const picker = useRef(null);
  const heading = useRef(null);
  const focusRequest = useRef(null);
  const purpose = mode === 'duty' ? 'view' : 'manage';
  const page = useRosterPage({ scope, key: ['units', purpose], onDenied, initialCursors: initial?.cursors,
    request: (cursor, signal) => rosterApi.units({ purpose, cursor }, signal) });
  // Navigation is only a hint. Require a fresh authorized row before loading any department data.
  const unit = page.rows.find(row => row.id === selected);
  const availableChoice = page.rows.some(row => row.id === choice);
  useLayoutEffect(() => {
    const target = unit ? heading.current : picker.current?.querySelector('select');
    if (!target || focusRequest.current !== (unit ? 'heading' : 'picker')) return;
    focusRequest.current = null;
    target.focus();
  }, [unit, page.loading]);
  const open = event => {
    event.preventDefault();
    if (!availableChoice) return;
    focusRequest.current = 'heading';
    setSelected(choice);
  };
  const change = () => {
    focusRequest.current = 'picker';
    setSelected('');
  };
  const browse = step => () => { setChoice(''); setSelected(''); step(); };
  return <>
    <PageHeader title={titles[mode]} actions={<RosterLinks {...{ mode, unit, scope }} cursors={page.cursors} />} />
    <div className="grid min-w-0 grid-cols-1 gap-4 p-4 sm:p-5">
      <RosterReadState page={page} label="roster departments" empty="No departments are available for this roster view.">
        {unit ? <div className="flex flex-wrap items-center gap-3">
          <h2 ref={heading} tabIndex={-1} className="font-heading text-lg font-medium [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-ring">{unit.name}</h2>
          <Button type="button" variant="outline" onClick={change}>Change department</Button>
        </div> : <form ref={picker} className="flex flex-wrap items-end gap-3" onSubmit={open}>
          <RosterSelect className="max-w-md flex-1 basis-56" label="Department" value={availableChoice ? choice : ''} onChange={event => setChoice(event.target.value)}>
            <option value="">Select department</option>
            {page.rows.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </RosterSelect>
          <Button type="submit" disabled={!availableChoice}>Open department</Button>
        </form>}
      </RosterReadState>
      {!unit && <RosterPageControls page={{ ...page, previous: browse(page.previous), next: browse(page.next) }} label="Departments" />}
      {unit && <DepartmentRoster key={unit.id} {...{ unit, mode, scope, writable, onDenied }} />}
    </div>
  </>;
}

function AuthorizedRoster({ mode, scope, writable }) {
  const [denied, setDenied] = useState(false);
  const onDenied = useCallback(() => setDenied(true), []);
  if (denied) return <><PageHeader title={titles[mode]} /><PageState variant="error" title="Roster access unavailable" action={() => setDenied(false)} /></>;
  return <Units {...{ mode, scope, writable, onDenied }} />;
}

export default function RosterWorkspace({ mode }) {
  const meta = usePageMeta({ title: titles[mode], breadcrumbs: [{ label: titles[mode], path: rosterPaths[mode] }] });
  const { user } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  const writable = network?.isReadOnly === false;
  const scope = hashQueryValue(JSON.stringify([authorizationScope(user, transport), writable, network?.networkDecision?.policy_version]));
  return <PageShell>
    {meta}
    {!hasRosterFeature(user) ? <PageState variant="error" title="Department rosters unavailable" />
      : network?.networkConfirmed !== true ? <PageState variant="loading" title="Checking current roster access" />
      : network.canRead !== true ? <PageState variant="error" title="Roster access unavailable" />
      : <AuthorizedRoster key={`${scope}:${mode}`} {...{ mode, scope, writable }} />}
  </PageShell>;
}
