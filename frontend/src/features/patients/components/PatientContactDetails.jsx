import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FieldError, Input, Label, TextField } from 'react-aria-components';
import Edit from 'lucide-react/dist/esm/icons/square-pen.js';
import { Button } from '@/components/ui/button';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { useAuth } from '@/lib/auth';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { currentNetworkReadOwnerValue, subscribeNetworkOwner } from '@/lib/api/v2/networkAccessGuard';
import { scopedNotificationLifetime, useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { userHasCapability } from '@/shared/lib/access';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { createKeyFactory } from '@/shared/lib/queryKeys';
import { contactDetailsPatch, contactValidationFields, patientContactApi } from '../api/contactDetails';

const contactKeys = createKeyFactory('patient-contact-details');
const fieldGrid = 'grid grid-cols-1 gap-x-4 gap-y-3 @lg:grid-cols-2';
const contactGroups = [
  { title: 'Contact information', fields: [
    { name: 'email', label: 'Email', type: 'email' },
    { name: 'phone_number', label: 'Phone number', type: 'tel' },
  ] },
  { title: 'Address', grid: '@2xl:grid-cols-4 @2xl:[&>*:nth-child(-n+2)]:col-span-2', fields: [
    { name: 'address_line1', label: 'Address line 1' },
    { name: 'address_line2', label: 'Address line 2' },
    { name: 'city', label: 'City' },
    { name: 'state', label: 'State or region' },
    { name: 'postal_code', label: 'Postal code' },
    { name: 'country', label: 'Country' },
  ] },
  { title: 'Emergency contact', grid: '@2xl:grid-cols-3', fields: [
    { name: 'emergency_contact_name', label: 'Contact name' },
    { name: 'emergency_contact_phone', label: 'Contact phone', type: 'tel' },
    { name: 'emergency_contact_relationship', label: 'Relationship' },
  ] },
];
const phoneFields = ['phone_number', 'emergency_contact_phone'];

function contactFieldHint(type) {
  if (type === 'email') return 'Enter a valid email address or clear the field.';
  if (type === 'tel') return 'Enter a phone number containing digits or clear the field.';
  return 'Enter shorter text using printable characters.';
}
const notices = {
  saved: 'Contact details saved.',
  conflict: 'Contact details changed since you opened the editor. Review the latest details before editing again.',
  denied: 'You no longer have access to edit contact details.',
  review: 'Review the latest contact details and acknowledge the pending change before saving again.',
  unconfirmed: 'The save could not be confirmed. Review the latest contact details before editing again.',
};

function hasContactAccess(user, network) {
  return Boolean(user?.id && userHasCapability(user, 'patient.demographics.view')
    && network?.networkConfirmed === true && network.canRead === true);
}

export default function PatientContactDetails({ patientId }) {
  const { user } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  const networkOwner = useSyncExternalStore(subscribeNetworkOwner, currentNetworkReadOwnerValue, currentNetworkReadOwnerValue);
  if (!patientId || !hasContactAccess(user, network)) return null;
  const canWrite = userHasCapability(user, 'patient.update') && network.canWrite() === true;
  const owner = hashQueryValue(JSON.stringify([transport, networkOwner, patientId, canWrite]));
  const { scope } = scopedNotificationLifetime(user, transport, network, owner, true);

  return <ContactRecord key={scope} patientId={patientId} scope={scope} canWrite={canWrite} />;
}

function ContactRecord({ patientId, scope, canWrite }) {
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const restoreFocus = useRef(false);
  const capture = useScopedNotifications(scope);
  const query = useQuery({
    queryKey: contactKeys.detail(scope),
    queryFn: async ({ signal }) => {
      const lease = capture();
      const details = await patientContactApi.get(patientId, { signal });
      if (signal.aborted || !lease.isCurrent()) throw new DOMException('Aborted', 'AbortError');
      return details;
    },
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  const current = !refreshing && !query.isError && query.isFetchedAfterMount && query.data;
  // A read failure unmounts the form. Discard the edit request too, so a
  // later healthy read reopens the record in view mode.
  if (query.isError && editing) setEditing(false);

  const focusEdit = useCallback((button) => {
    if (button && restoreFocus.current) {
      button.focus();
      restoreFocus.current = false;
    }
  }, []);

  function cancel() {
    restoreFocus.current = true;
    setEditing(false);
  }

  async function finish(result) {
    const lease = capture();
    restoreFocus.current = true;
    setNotice(result);
    setEditing(false);
    setRefreshing(true);
    try {
      await query.refetch();
    } finally {
      if (lease.isCurrent()) setRefreshing(false);
    }
  }

  return (
    <section aria-label="Patient contact details" className="@container space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg text-foreground">Contact details</h2>
        {current && canWrite && !editing && notice !== 'denied' && (
          <Button ref={focusEdit} type="button" variant="outline" size="sm" onClick={() => { setNotice(null); setEditing(true); }}>
            <Edit className="size-4" />
            Edit contact details
          </Button>
        )}
      </div>
      {notice && <p role={notice === 'saved' ? 'status' : 'alert'} className="text-sm text-muted-foreground">{notices[notice]}</p>}
      {query.isError ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-muted-foreground">Contact details are unavailable.</p>
          <Button type="button" size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>Reload contact details</Button>
        </div>
      ) : !current ? (
        <p role="status" className="text-sm text-muted-foreground">Loading contact details…</p>
      ) : editing && canWrite ? (
        <ContactEditor record={query.data} patientId={patientId} capture={capture} onCancel={cancel} onFinish={finish} />
      ) : (
        <ContactValues record={query.data} />
      )}
    </section>
  );
}

function ContactValues({ record }) {
  return (
    <div className="divide-y divide-border">
      {contactGroups.map(({ title, fields, grid = '' }, index) => (
        <div key={title} className="space-y-2 py-3 first:pt-0 last:pb-0">
          <h3 className={index ? 'text-sm font-semibold' : 'sr-only'}>{title}</h3>
          <dl className={`${fieldGrid} ${grid}`}>
            {fields.map(({ name, label }) => (
              <div key={name} className="min-w-0">
                <dt className="mb-1 text-xs font-medium text-muted-foreground">{label}</dt>
                <dd className="text-sm wrap-anywhere">{record[name] || <span className="text-muted-foreground">Not provided</span>}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}

function ContactEditor({ record, patientId, capture, onCancel, onFinish }) {
  const [baseline] = useState(record);
  const [draft, setDraft] = useState({});
  const [invalidFields, setInvalidFields] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const pending = useRef(null);
  const firstField = useRef(null);
  const form = useRef(null);
  const patch = contactDetailsPatch(baseline, draft);
  const firstInvalid = invalidFields.values().next().value;

  useLayoutEffect(() => {
    firstField.current?.focus();
    return () => pending.current?.abort();
  }, []);

  useLayoutEffect(() => {
    if (!busy && firstInvalid) form.current?.elements.namedItem(firstInvalid)?.focus();
  }, [busy, firstInvalid]);

  async function submit(event) {
    event.preventDefault();
    if (pending.current || !patch) return;
    const lease = capture();
    if (!lease.isCurrent()) return;
    const invalidPhones = phoneFields.filter(name => patch[name] && !/[0-9]/.test(patch[name]));
    if (invalidPhones.length) {
      setInvalidFields(new Set(invalidPhones));
      form.current?.elements.namedItem(invalidPhones[0])?.focus();
      return;
    }
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && lease.isCurrent();
    pending.current = controller;
    setBusy(true);
    setInvalidFields(new Set());
    let result;
    try {
      await patientContactApi.update(patientId, patch, { signal: controller.signal });
      result = 'saved';
    } catch (error) {
      if (!isCurrent()) return;
      const fields = contactValidationFields(error);
      if (fields.length > 0) {
        setInvalidFields(new Set(fields));
      } else if (error?.status === 409 && error.data?.error?.code === 'patient_contact_version_conflict') {
        result = 'conflict';
      } else if (error?.data?.error?.code === 'write_review_required') {
        result = 'review';
      } else if ([401, 403, 404].includes(error?.status)) {
        result = 'denied';
      } else {
        result = 'unconfirmed';
      }
    } finally {
      pending.current = null;
      if (isCurrent()) {
        setBusy(false);
        if (result) void onFinish(result);
      }
    }
  }

  return (
    <form ref={form} aria-label="Edit contact details" noValidate onSubmit={submit} className="space-y-4">
      {contactGroups.map(({ title, fields, grid = '' }, index) => (
        <fieldset key={title} disabled={busy} className="min-w-0">
          <legend className={index ? 'mb-2 text-sm font-semibold' : 'sr-only'}>{title}</legend>
          <div className={`${fieldGrid} ${grid}`}>
            {fields.map(({ name, label, type }) => (
              <TextField key={name} name={name} type={type} autoComplete="off"
                value={draft[name] ?? baseline[name] ?? ''}
                isDisabled={busy} isInvalid={invalidFields.has(name)} validationBehavior="aria"
                onChange={(value) => {
                  setDraft(previous => ({ ...previous, [name]: value }));
                  if (invalidFields.has(name)) {
                    const next = new Set(invalidFields);
                    next.delete(name);
                    setInvalidFields(next);
                  }
                }}
                className="flex min-w-0 flex-col gap-1.5">
                <Label className="text-sm font-medium">{label}</Label>
                <Input ref={name === 'email' ? firstField : undefined}
                  className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 aria-invalid:border-destructive md:text-sm" />
                <FieldError className="text-sm text-destructive">{contactFieldHint(type)}</FieldError>
              </TextField>
            ))}
          </div>
        </fieldset>
      ))}
      {firstInvalid && <p role="alert" className="text-sm text-destructive">Check the highlighted contact details.</p>}
      <div className="flex flex-wrap gap-2 border-t border-border pt-3">
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={busy || !patch}>{busy ? 'Saving contact details…' : 'Save contact details'}</Button>
      </div>
    </form>
  );
}
