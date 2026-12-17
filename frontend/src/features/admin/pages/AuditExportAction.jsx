import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Download from 'lucide-react/dist/esm/icons/download.js';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { tokenClaims } from '@/features/auth/clock';
import { useAuth } from '@/lib/auth';
import { getV2ClientScopeKey, subscribeV2ClientScope, v2Api, v2ApiWithResponseValidation } from '@/lib/api/v2/client';
import {
  currentConfirmedNetworkDecision, currentNetworkPrincipal, currentNetworkReadOwnerValue,
} from '@/lib/api/v2/networkAccessGuard';
import { acknowledgeWriteReview, assertExactWriteRecoveryReviewCurrent, auditExportRecoveryCandidate } from '@/lib/api/v2/writeUncertainty';
import { userHasCapability } from '@/shared/lib/access';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { serverClock } from '@/shared/lib/serverClock';

const EVENT_TYPES = new Set([
  'admin.authority_appointment.created',
  'admin.delegation.created',
  'admin.feature_entitlement.deleted',
  'admin.feature_entitlement.updated',
  'admin.permission_assignment.created',
  'admin.position.created',
  'admin.position_template.created',
  'admin.staff.created',
  'admin.staff.password_reset_forced',
  'admin.staff.updated',
]);
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|\+00:00)$/;
const UTC_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86_400_000;
const RANGE_ERRORS = new Set(['audit_export_invalid_range', 'audit_export_too_many_events']);

function validReceipt(receipt, command) {
  return receipt?.request_id === command.request_id
    && UTC_DATE.test(receipt.start_date) && UTC_DATE.test(receipt.end_date)
    && receipt.start_date === command.start_date
    && receipt.end_date === command.end_date
    && (Date.parse(receipt.end_date) - Date.parse(receipt.start_date)) / DAY >= 0
    && (Date.parse(receipt.end_date) - Date.parse(receipt.start_date)) / DAY <= 6
    && UTC_TIME.test(receipt.prepared_at)
    && UTC_TIME.test(receipt.expires_at)
    && Date.parse(receipt.expires_at) - Date.parse(receipt.prepared_at) === 900_000
    && Number.isInteger(receipt.event_count) && receipt.event_count >= 0 && receipt.event_count <= 250;
}

function csvContents(data, expected, clock) {
  const receipt = data?.receipt;
  if (!validReceipt(receipt, expected)
    || receipt.prepared_at !== expected.prepared_at || receipt.expires_at !== expected.expires_at
    || receipt.event_count !== expected.event_count || !Array.isArray(data.events)
    || data.events.length !== receipt.event_count || !(clock.remaining(receipt.expires_at) > 0)) {
    throw new Error('Invalid export evidence');
  }
  const csv = ['occurred_at,event_type'];
  for (const event of data.events) {
    if (!UTC_TIME.test(event?.occurred_at) || !Number.isFinite(Date.parse(event.occurred_at))
      || !EVENT_TYPES.has(event.event_type)
      || event.occurred_at.slice(0, 10) < receipt.start_date
      || event.occurred_at.slice(0, 10) > receipt.end_date) {
      throw new Error('Invalid export event');
    }
    csv.push(`${event.occurred_at},${event.event_type}`);
  }
  return csv.join('\r\n');
}

function saveCsv(contents, receipt) {
  const url = URL.createObjectURL(new Blob([contents], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `audit-events-${receipt.start_date}-to-${receipt.end_date}.csv`;
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

function AuditExportDialog({ enabled, authority, transport, getAccessToken }) {
  const [open, setOpen] = useState(false);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [command, setCommand] = useState(null);
  const [receiptOnly, setReceiptOnly] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [reviewId, setReviewId] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(null);
  useEffect(() => () => pending.current?.abort(), []);

  function currentClock() {
    const decision = currentConfirmedNetworkDecision(transport, authority);
    return decision?.read_only === false ? serverClock(decision) : null;
  }

  useEffect(() => {
    if (!receipt) return undefined;
    const decision = currentConfirmedNetworkDecision(transport, authority);
    const milliseconds = serverClock(decision)?.remaining(receipt.expires_at);
    if (!(milliseconds > 0)) return undefined;
    const timer = setTimeout(() => {
      setReceipt(null);
      setCommand(null);
      setReviewId(null);
      setMessage('Your audit export expired. Prepare a new export to download it.');
    }, milliseconds + 1);
    return () => clearTimeout(timer);
  }, [authority, receipt, transport]);

  async function execute(kind, original) {
    if (pending.current || !enabled) return;
    const token = getAccessToken();
    const owner = currentNetworkReadOwnerValue();
    if (!token || !owner || !currentClock()) {
      setMessage('Confirm your current access before continuing.');
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setMessage('');
    const current = () => !controller.signal.aborted && token === getAccessToken()
      && transport === getV2ClientScopeKey() && owner === currentNetworkReadOwnerValue()
      && currentClock();
    const options = { signal: controller.signal };
    try {
      if (kind === 'download') {
        const { data } = await v2Api.postAdminAuditExportDownload({ request_id: original.request_id }, options);
        const clock = current();
        if (!clock) return;
        const contents = csvContents(data, original, clock);
        const passwordDeadline = new Date((tokenClaims(token).auth_time + 900) * 1000).toISOString();
        if (!(current()?.remaining(original.expires_at) > 0) || !(clock.remaining(passwordDeadline) > 0)) {
          throw new Error('Export authorization expired');
        }
        saveCsv(contents, original);
        return;
      }
      if (kind === 'recover') {
        const candidate = await auditExportRecoveryCandidate();
        if (!current()) return;
        if (!candidate) {
          setMessage('No saved export was found for this sign-in.');
          return;
        }
        original = { request_id: candidate.requestId };
      }
      const reply = kind === 'prepare'
        ? await v2ApiWithResponseValidation(({ data }) => {
          if (!validReceipt(data, original) || !(current()?.remaining(data.expires_at) > 0)) {
            throw new Error('Invalid export receipt');
          }
        }).postAdminAuditExport(original, options)
        : await v2Api.getAdminAuditExportReceipt({ request_id: original.request_id }, options);
      const { data } = reply;
      const clock = current();
      if (!clock) return;
      const recovered = kind === 'recover'
        ? { ...original, start_date: data?.start_date, end_date: data?.end_date }
        : original;
      if (!validReceipt(data, recovered) || !(clock.remaining(data.expires_at) > 0)) {
        throw new Error('Invalid export receipt');
      }
      if (kind === 'recover') {
        setStartDate(recovered.start_date);
        setEndDate(recovered.end_date);
        setCommand(recovered);
        setReceiptOnly(true);
      }
      setReceipt(data);
      if (kind !== 'prepare') {
        const candidate = await auditExportRecoveryCandidate();
        if (current() && candidate?.requestId === recovered.request_id) {
          assertExactWriteRecoveryReviewCurrent(reply, candidate.reviewId);
          setReviewId(candidate.reviewId);
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = error?.data?.error?.code;
      if (code === 'audit_export_unavailable' && (kind === 'receipt' || kind === 'recover')) {
        setReceipt(null);
        setMessage('The saved export is unavailable or has expired.');
        const candidate = await auditExportRecoveryCandidate();
        if (current() && candidate?.requestId === original?.request_id) {
          try {
            assertExactWriteRecoveryReviewCurrent(error, candidate.reviewId);
            setReviewId(candidate.reviewId);
          } catch {
            setReviewId(null);
          }
        }
      } else if (code === 'audit_export_unavailable' && kind === 'prepare') {
        setCommand(null);
        setReceipt(null);
        setMessage('Your audit export expired. Prepare a new export to download it.');
      } else if (RANGE_ERRORS.has(code) && kind === 'prepare') {
        setCommand(null);
        setMessage(code === 'audit_export_too_many_events'
          ? 'More than 250 events match. Choose a shorter date range.'
          : 'Choose one to seven UTC dates ending today or earlier.');
      } else {
        if (error?.status === 403 || kind === 'download') setReceipt(null);
        const failure = {
          download: 'The file could not be downloaded. Check the saved request.',
          prepare: 'The export could not be confirmed. Check the saved request or retry this preparation.',
        };
        setMessage(failure[kind] ?? 'The saved export is unavailable or has expired.');
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }

  function prepare(event) {
    event.preventDefault();
    const days = (Date.parse(endDate) - Date.parse(startDate)) / DAY;
    if (!(days >= 0 && days <= 6)) {
      setMessage('Choose one to seven UTC dates.');
      return;
    }
    const original = { request_id: crypto.randomUUID(), start_date: startDate, end_date: endDate };
    setCommand(original);
    setReceiptOnly(false);
    void execute('prepare', original);
  }

  async function acknowledge() {
    if (!reviewId || busy || !enabled || !currentClock()) return;
    setBusy(true);
    try {
      await acknowledgeWriteReview(reviewId, currentNetworkPrincipal());
      setReviewId(null);
      if (!receipt) {
        setCommand(null);
        setMessage('You can prepare a new audit export.');
      }
    } catch {
      setReviewId(null);
      setMessage('The saved export review changed. Check the saved export again.');
    } finally {
      setBusy(false);
    }
  }

  const downloadable = enabled && receipt && currentClock()?.remaining(receipt.expires_at) > 0;
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={!enabled}>
          <Download className="mr-2 size-4" aria-hidden="true" /> Prepare audit export
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Audit export</DialogTitle>
          <DialogDescription>
            Choose up to seven UTC dates. The CSV includes timestamps and approved administrative event types.
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={prepare}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1">
              <Label htmlFor="audit-export-start">From (UTC)</Label>
              <Input id="audit-export-start" type="date" value={startDate} required disabled={Boolean(command) || !enabled} onChange={(event) => setStartDate(event.target.value)} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="audit-export-end">Through (UTC)</Label>
              <Input id="audit-export-end" type="date" value={endDate} required disabled={Boolean(command) || !enabled} onChange={(event) => setEndDate(event.target.value)} />
            </div>
          </div>
          {message && <p role="status" className="text-sm">{message}</p>}
          {downloadable && (
            <p role="status" className="text-sm">
              {receipt.event_count} events. Available until {receipt.expires_at.slice(11, 16)} UTC.
            </p>
          )}
          <DialogFooter>
            {reviewId ? (
              <Button type="button" disabled={busy || !enabled} onClick={acknowledge}>Acknowledge saved export</Button>
            ) : command ? (
              <>
                <Button type="button" variant="outline" disabled={!enabled || busy} onClick={() => execute('receipt', command)}>Check saved export</Button>
                {downloadable ? (
                  <>
                    <Button type="button" variant="outline" disabled={busy} onClick={() => {
                      setReceipt(null);
                      setCommand(null);
                      setReviewId(null);
                      setMessage('');
                    }}>New export</Button>
                    <Button type="button" disabled={busy} onClick={() => execute('download', receipt)}>Download CSV</Button>
                  </>
                ) : !receiptOnly && (
                  <Button type="button" disabled={!enabled || busy} onClick={() => execute('prepare', command)}>Retry preparation</Button>
                )}
              </>
            ) : (
              <>
                <Button type="button" variant="outline" disabled={!enabled || busy} onClick={() => execute('recover')}>Find saved export</Button>
                <Button type="submit" disabled={!enabled || busy}>Prepare export</Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AuditExportAction() {
  const { user, sessionReady, getAccessToken } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  const access = user?.accessContext;
  if (!userHasCapability(user, 'admin.authority.manage') || !access?.features?.includes('admin')) return null;
  const principalKey = hashQueryValue(JSON.stringify([user.id, access.facility_id, access.active_profile,
    access.session_version, access.permission_version]));
  const enabled = Boolean(sessionReady && network?.networkConfirmed && !network.isReadOnly && getAccessToken);
  return <AuditExportDialog key={principalKey} enabled={enabled} authority={authorizationIdentity(user)}
    transport={transport} getAccessToken={getAccessToken} />;
}
