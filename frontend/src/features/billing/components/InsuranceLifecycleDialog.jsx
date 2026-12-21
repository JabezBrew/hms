import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import PatientSelector from '@/components/patients/PatientSelector';
import { resolvePatientDisplayName } from '@/features/patients/utils/resolvePatientDisplayName';
import { markWriteResponseUncertain } from '@/lib/api/v2/writeUncertainty';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { insuranceId, insuranceLifecycleApi, insuranceReceipt } from '../api/insuranceLifecycle';
import { insuranceLifecycleKeys, useInsuranceDirectory } from '../hooks/useInsuranceLifecycleAccess';

const EMPTY_FIELDS = {
  provider: { kind: 'provider', code: '', name: '', payer_type: 'commercial' },
  plan: { kind: 'plan', provider_id: '', code: '', name: '', coverage_percentage: '' },
  patient_policy: { kind: 'patient_policy', patient_id: '', plan_id: '', policy_number: '', member_id: null, subscriber_number: null, valid_from: '', valid_until: null },
};
const errors = {
  insurance_change_invalid: 'Review the record fields before saving.',
  insurance_identity_changed: 'The original record identity must be retained.',
  insurance_version_changed: 'This record changed. Reload it before making a new review.',
  insurance_inactive_parent: 'Choose an active provider and plan.',
  insurance_identifier_used: 'A record already uses this identifier.',
  insurance_request_conflict: 'This request was already used for another change.',
  write_review_required: 'Review the earlier unresolved request before saving another change.',
};

function useInsuranceRecordCommand(access, onSaved) {
  const capture = useScopedNotifications(access.scope);
  const operation = useRef(null);
  const [state, setState] = useState({ pending: false, saved: false, error: null, unknown: false });
  useLayoutEffect(() => () => { operation.current?.abort(); operation.current = null; }, [access.scope]);
  async function save(input) {
    if (operation.current || state.unknown || state.saved || !access.canWrite) return;
    const controller = new AbortController();
    const lease = capture();
    const assertCurrent = () => {
      if (operation.current !== controller || !lease.isCurrent()) throw new DOMException('Insurance access changed.', 'AbortError');
      access.assertCurrent(true);
    };
    operation.current = controller;
    setState({ pending: true, saved: false, error: null, unknown: false });
    let response;
    let dispatched = false;
    try {
      response = await insuranceLifecycleApi.write(input, access.actorId, {
        assertCurrent, onDispatch: () => { dispatched = true; }, signal: controller.signal,
      });
      assertCurrent();
      insuranceReceipt(response?.data, input.client_request_id, access.actorId, input);
      setState({ pending: false, saved: true, error: null, unknown: false });
    } catch (error) {
      if (response) {
        try { markWriteResponseUncertain(response); } catch { /* Retain the existing write barrier. */ }
      }
      if (operation.current !== controller || !lease.isCurrent()) return;
      const code = error?.data?.error?.code;
      const unknown = Boolean(response) || (dispatched && (!error?.status || error.status >= 500 || code?.endsWith('_unconfirmed')));
      setState({ pending: false, saved: false, unknown, error: unknown ? 'The save could not be confirmed. Check the original insurance change.'
        : errors[code] ?? 'The insurance record could not be saved.' });
      return;
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setState((previous) => ({ ...previous, pending: false }));
      }
    }
    onSaved();
  }
  return { ...state, save, busy: () => Boolean(operation.current), clearError: () => setState((previous) => ({ ...previous, error: null })) };
}

export function InsuranceLifecycleDialog({ access, selection, onClose, onSaved, returnFocus }) {
  const { kind, row } = selection;
  const record = useQuery({
    queryKey: insuranceLifecycleKeys.detail(hashQueryValue(JSON.stringify([access.scope, kind, row?.id]))),
    queryFn: ({ signal }) => insuranceLifecycleApi.detail(kind, row.id, access.assertCurrent, signal),
    enabled: access.canWrite && Boolean(row), gcTime: 0, retry: false,
    refetchOnMount: 'always', refetchOnWindowFocus: false,
  });
  const command = useInsuranceRecordCommand(access, onSaved);
  const close = () => { if (!command.busy()) onClose(); };
  const current = row ? (record.isFetchedAfterMount && !record.isFetching && !record.isError ? record.data : null) : { id: null, version: null, fields: EMPTY_FIELDS[kind], is_active: true };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-2xl"
        onInteractOutside={(event) => { if (command.busy()) event.preventDefault(); }}
        onEscapeKeyDown={(event) => { if (command.busy()) event.preventDefault(); }}
        onCloseAutoFocus={(event) => { event.preventDefault(); returnFocus(); }}>
        <DialogHeader>
          <DialogTitle>Insurance record</DialogTitle>
          <DialogDescription>{kind === 'patient_policy' ? 'Record the policy reported by the patient. Eligibility is unverified.' : 'Manage this facility’s insurance catalog.'}</DialogDescription>
        </DialogHeader>
        {command.saved ? <p role="status">Insurance change saved.</p>
          : command.pending ? <p role="status">Saving insurance change…</p>
          : command.unknown ? <p role="alert">{command.error}</p>
          : record.isError ? <p role="alert">This insurance record is unavailable.</p>
          : !current ? <p role="status">Loading the current insurance record…</p>
          : <InsuranceRecordForm key={record.dataUpdatedAt} access={access} current={current} row={row} command={command}
              reload={() => { command.clearError(); if (row) void record.refetch(); }} />}
        <DialogFooter><Button type="button" variant="outline" disabled={command.pending} onClick={close}>{command.saved ? 'Done' : 'Close insurance record'}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function InsuranceRecordForm({ access, current, row, command, reload }) {
  const [draft, setDraft] = useState(current.fields);
  const [active, setActive] = useState(current.is_active);
  const [review, setReview] = useState(null);
  const [patient, setPatient] = useState(null);
  const [provider, setProvider] = useState(null);
  const [plan, setPlan] = useState(null);
  const change = (patch) => setDraft((old) => ({ ...old, ...patch }));
  const kind = draft.kind;
  // The authorized detail is current. A paged list may still show the previous plan.
  const stalePolicy = row && kind === 'patient_policy'
    && (row.patient_id !== current.fields.patient_id || row.plan_id !== current.fields.plan_id);
  if (stalePolicy) {
    return <p role="alert">This policy has changed. Reload this page before reviewing it.</p>;
  }
  const choosingPlan = !row || !draft.plan_id || Boolean(plan);
  function selectProvider(choice) {
    setProvider(choice);
    setPlan(null);
    change(kind === 'plan' ? { provider_id: choice?.id ?? '' } : { plan_id: '' });
  }
  const fields = Object.fromEntries(Object.entries(draft).map(([key, value]) => {
    if (key === 'coverage_percentage') return [key, value === '' ? null : Number(value)];
    if (typeof value !== 'string' || value === current.fields[key]) return [key, value];
    const trimmed = value.trim();
    return [key, ['member_id', 'subscriber_number', 'valid_until'].includes(key) && !trimmed ? null : trimmed];
  }));
  const planReady = kind !== 'plan' || (insuranceId(fields.provider_id) && Number.isInteger(fields.coverage_percentage));
  const invalidDates = fields.valid_until && fields.valid_until < fields.valid_from;
  const policyReady = kind !== 'patient_policy' || (insuranceId(fields.patient_id) && insuranceId(fields.plan_id)
    && fields.policy_number && fields.valid_from && !invalidDates);
  const retainingLegacy = Boolean(row && !active && Object.entries(fields).every(([key, value]) => value === current.fields[key]));
  const complete = retainingLegacy || ((kind === 'patient_policy' || (fields.name && fields.code)) && planReady && policyReady);

  function prepare(event) {
    event.preventDefault();
    if (!complete || !access.canWrite) return;
    setReview({ client_request_id: crypto.randomUUID(), id: current.id, expected_version: current.version, is_active: active, fields });
  }
  return (
    <div className="space-y-3">
      {command.error && <Alert variant="destructive"><AlertDescription>{command.error} <Button type="button" variant="outline" size="sm" onClick={reload}>{row ? 'Reload insurance record' : 'Review fields'}</Button></AlertDescription></Alert>}
      {review ? <>
        <InsuranceReview review={review} row={row} patient={patient} provider={provider} plan={plan} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => setReview(null)}>Edit fields</Button>
          <Button type="button" disabled={Boolean(command.error)} onClick={() => command.save(review)}>Save insurance change</Button>
        </div>
      </> : <form className="space-y-4" onSubmit={prepare}>
        {kind === 'patient_policy' ? <>
          {row ? <p className="font-medium">{row.patient_name}</p> : <PatientSelector selectedPatient={patient} onPatientSelect={(selected) => {
            const patientId = selected?.local_data?.id ?? selected?.id;
            if (insuranceId(patientId)) { setPatient(selected); change({ patient_id: patientId }); }
          }} />}
          {!choosingPlan && <div className="flex flex-wrap items-center gap-2"><span>Plan {row.plan_name}</span><Button type="button" size="sm" variant="outline" onClick={() => selectProvider(null)}>Change plan</Button></div>}
          {choosingPlan && <div className="grid gap-3 sm:grid-cols-2">
            <DirectorySelect access={access} kind="provider" choice={provider} onChange={selectProvider} />
            {provider && <DirectorySelect key={provider.id} access={access} kind="plan" providerId={provider.id} choice={plan}
              onChange={(choice) => { setPlan(choice); change({ plan_id: choice?.id ?? '' }); }} />}
          </div>}
          <div className="grid gap-3 sm:grid-cols-2">
            <RecordInput label="Policy number" value={draft.policy_number} onChange={(value) => change({ policy_number: value })} required={!retainingLegacy} />
            <RecordInput label="Member ID" value={draft.member_id} onChange={(value) => change({ member_id: value })} />
            <RecordInput label="Subscriber number" value={draft.subscriber_number} onChange={(value) => change({ subscriber_number: value })} />
            <RecordInput label="Valid from" type="date" value={draft.valid_from} onChange={(value) => change({ valid_from: value })} required={!retainingLegacy} />
            <RecordInput label="Valid through" type="date" value={draft.valid_until} onChange={(value) => change({ valid_until: value })} />
          </div>
          {!retainingLegacy && invalidDates && <p role="alert" className="text-sm text-destructive">Valid through must be on or after Valid from.</p>}
        </> : <>
          <div className="grid gap-3 sm:grid-cols-2">
            <RecordInput label="Code" value={draft.code} onChange={(value) => change({ code: value })} readOnly={Boolean(row)} required={!retainingLegacy} />
            <RecordInput label="Name" value={draft.name} onChange={(value) => change({ name: value })} required={!retainingLegacy} />
          </div>
          {kind === 'provider' ? <ProviderType value={draft.payer_type} disabled={Boolean(row)} onChange={(value) => change({ payer_type: value })} />
            : <>
              {row ? <p>Provider {row.provider_name}</p> : <DirectorySelect access={access} kind="provider" choice={provider} onChange={selectProvider} />}
              <RecordInput label="Catalog coverage percentage" type="number" min={retainingLegacy ? undefined : 0} max={retainingLegacy ? undefined : 100} step="1" value={draft.coverage_percentage} onChange={(value) => change({ coverage_percentage: value })} required={!retainingLegacy} />
            </>}
        </>}
        {row && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} /> Active record</label>}
        <Button type="submit" disabled={!complete || Boolean(command.error)}>Review insurance change</Button>
      </form>}
    </div>
  );
}

function InsuranceReview({ review, row, patient, provider, plan }) {
  const { fields } = review;
  const patientCode = row?.patient_code ?? patient?.medical_record_number ?? patient?.local_data?.medical_record_number;
  const providerName = provider?.name ?? row?.provider_name;
  return (
    <div className="space-y-1 [overflow-wrap:anywhere]" aria-label="Reviewed insurance change">
      {fields.kind === 'patient_policy' ? <>
        <p className="font-medium">Patient: {row?.patient_name || resolvePatientDisplayName(patient)}{patientCode && ` · ${patientCode}`}</p>
        <p>Provider: {providerName}</p>
        <p>Plan: {plan?.name ?? row?.plan_name}</p>
        <p>Policy number: {fields.policy_number}</p>
        <p>Member ID: {fields.member_id || 'Not provided'}</p>
        <p>Subscriber number: {fields.subscriber_number || 'Not provided'}</p>
        <p>{fields.valid_from} to {fields.valid_until || 'no end date'}</p>
      </> : <>
        <p className="font-medium">{fields.name}</p>
        <p>Code: {fields.code}</p>
        {fields.kind === 'provider' ? <p>Payer type: {fields.payer_type}</p> : <>
          <p>Provider: {providerName}</p>
          <p>Catalog coverage percentage {fields.coverage_percentage}%</p>
        </>}
      </>}
      <p>{review.is_active ? 'Active record' : 'Inactive record'}</p>
    </div>
  );
}

function FieldLabel({ id, label, required }) {
  return <div className="flex flex-wrap items-baseline gap-2">
    <Label htmlFor={id}>{label}</Label>
    {required && <span className="text-xs text-muted-foreground">Required</span>}
  </div>;
}

function RecordInput({ label, value, onChange, ...props }) {
  const id = useId();
  return <div className="grid min-w-0 gap-2"><FieldLabel id={id} label={label} required={props.required} /><Input id={id} value={value ?? ''} onChange={(event) => onChange(event.target.value)} {...props} /></div>;
}

function ProviderType({ value, disabled, onChange }) {
  const id = useId();
  const types = ['commercial', 'nhis', 'private', 'other'];
  return <div className="grid gap-2"><Label htmlFor={id}>Payer type</Label><select id={id} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} className="h-9 rounded-md border bg-background px-2 text-sm">
    {[...new Set([...types, value])].map((type) => <option key={type} value={type}>{type === 'nhis' ? 'NHIS' : type}</option>)}
  </select></div>;
}

function DirectorySelect({ access, kind, providerId, choice, onChange }) {
  const id = useId();
  const [cursors, setCursors] = useState([null]);
  const query = useInsuranceDirectory(access, kind, { cursor: cursors.at(-1), is_active: true, provider_id: providerId });
  const current = query.isFetchedAfterMount && !query.isFetching && !query.isError ? query.data : null;
  const rows = current?.data ?? [];
  const label = kind === 'provider' ? 'Provider' : 'Plan';
  function select(event) {
    const selected = rows.find((row) => row.id === event.target.value);
    if (selected) onChange({ id: selected.id, name: selected.name });
  }
  return <div className="grid min-w-0 gap-2">
    <FieldLabel id={id} label={label} required />
    <select id={id} value={choice?.id ?? ''} required disabled={!current} onChange={select} className="h-9 min-w-0 rounded-md border bg-background px-2 text-sm">
      <option value="" disabled>{query.isError ? `${label} unavailable` : `Select ${label.toLowerCase()}`}</option>
      {choice && !rows.some((row) => row.id === choice.id) && <option value={choice.id}>{choice.name}</option>}
      {rows.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
    </select>
    <div className="flex flex-wrap gap-2">
      {cursors.length > 1 && <Button type="button" variant="outline" size="sm" onClick={() => { onChange(null); setCursors((all) => all.slice(0, -1)); }}>Previous {label.toLowerCase()} page</Button>}
      {current?.page?.next_cursor && <Button type="button" variant="outline" size="sm" onClick={() => { onChange(null); setCursors((all) => [...all, current.page.next_cursor]); }}>Next {label.toLowerCase()} page</Button>}
    </div>
  </div>;
}
