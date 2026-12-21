import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuditExportAction } from './AuditExportAction';
import { dismissFactorRequirement, getFactorRequirement } from '@/shared/lib/factorRequiredSignal';

const mocks = vi.hoisted(() => ({
  prepare: vi.fn(), read: vi.fn(), download: vi.fn(), candidate: vi.fn(), exact: vi.fn(),
  token: 'test-token', remaining: 60_000,
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({
  sessionReady: true,
  getAccessToken: () => mocks.token,
  user: { id: 'actor', adminAccess: { capabilities: ['admin.authority.manage'] }, accessContext: {
    features: ['admin'], facility_id: 'facility', active_profile: 'hospital',
    auth_security: { session_assurance: { method: 'passkey', credential_id: 'synthetic-key', expires_at: '2026-12-10T08:15:00Z' } },
  } },
}) }));
vi.mock('@/contexts/ReadOnlyModeContext', () => ({ useReadOnlyMode: () => ({ networkConfirmed: true, isReadOnly: false }) }));
vi.mock('@/lib/api/v2/client', () => ({
  getV2ClientScopeKey: () => 'synthetic-transport', subscribeV2ClientScope: () => () => {},
  v2Api: { getAdminAuditExportReceipt: mocks.read, postAdminAuditExportDownload: mocks.download },
  v2ApiWithResponseValidation: (validate) => ({ postAdminAuditExport: async (...args) => {
    const response = await mocks.prepare(...args);
    validate(response);
    return response;
  } }),
}));
vi.mock('@/lib/api/v2/networkAccessGuard', () => ({
  currentConfirmedNetworkDecision: () => ({ read_only: false }), currentNetworkReadOwnerValue: () => 'synthetic-owner',
}));
vi.mock('@/lib/api/v2/writeUncertainty', () => ({
  auditExportRecoveryCandidate: mocks.candidate, assertExactWriteRecoveryReviewCurrent: mocks.exact,
}));
vi.mock('@/features/auth/clock', () => ({ tokenClaims: () => ({ auth_time: 1797508800 }) }));
vi.mock('@/shared/lib/serverClock', () => ({ serverClock: () => ({ remaining: () => mocks.remaining }) }));

const occurredAt = '2026-12-10T07:00:00Z';
const startDate = '2026-12-10';
const exportableKind = 'admin.staff.created';
let saveBlob;
let clickLink;

function prepared(input) {
  return { ...input, prepared_at: '2026-12-10T08:00:00Z', expires_at: '2026-12-10T08:15:00Z', event_count: 1 };
}

function startPreparation() {
  render(<AuditExportAction />);
  fireEvent.click(screen.getByRole('button', { name: 'Prepare audit export' }));
  fireEvent.change(screen.getByLabelText('From (UTC)'), { target: { value: startDate } });
  fireEvent.change(screen.getByLabelText('Through (UTC)'), { target: { value: startDate } });
  fireEvent.click(screen.getByRole('button', { name: 'Prepare export', exact: true }));
}

async function openPreparedExport() {
  startPreparation();
  await screen.findByRole('button', { name: 'Download CSV' });
  return mocks.prepare.mock.calls[0][0];
}

function blobText(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsText(blob);
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.token = 'test-token';
  mocks.remaining = 60_000;
  mocks.candidate.mockResolvedValue(null);
  mocks.prepare.mockImplementation(async (input) => ({ data: prepared(input) }));
  saveBlob = vi.fn(() => 'blob:synthetic');
  class TestUrl extends URL {
    static createObjectURL = saveBlob;
    static revokeObjectURL = vi.fn();
  }
  vi.stubGlobal('URL', TestUrl);
  clickLink = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  dismissFactorRequirement();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('directs stale credentials to verification before a new request is issued', async () => {
  mocks.remaining = 0;
  startPreparation();
  fireEvent.click(await screen.findByRole('button', { name: 'Continue to identity verification' }));
  expect(getFactorRequirement()).toBeTruthy();
  expect(mocks.prepare).not.toHaveBeenCalled();
});

it('keeps the exact original request through a lost reply and a failed status check', async () => {
  mocks.prepare.mockRejectedValueOnce({ status: 0 });
  startPreparation();
  const check = await screen.findByRole('button', { name: 'Check saved export' });
  const original = mocks.prepare.mock.calls[0][0];
  mocks.read.mockRejectedValueOnce({ status: 0 });
  fireEvent.click(check);
  await screen.findByText(/status is unknown/i);
  expect(screen.queryByText(/unavailable or has expired/i)).toBeNull();
  mocks.read.mockResolvedValueOnce({ data: prepared(original) });
  fireEvent.click(check);
  await screen.findByRole('button', { name: 'Download CSV' });
  expect(mocks.read.mock.calls.map(([input]) => input.request_id)).toEqual([original.request_id, original.request_id]);
  expect(mocks.prepare).toHaveBeenCalledTimes(1);
});

it('does not label a credential challenge as an expired export or automatically replay it', async () => {
  mocks.prepare.mockRejectedValueOnce({ status: 0 });
  startPreparation();
  mocks.read.mockRejectedValueOnce({ status: 403, data: { error: { code: 'reauth_required' } } });
  fireEvent.click(await screen.findByRole('button', { name: 'Check saved export' }));
  await screen.findByRole('button', { name: 'Continue to identity verification' });
  expect(screen.queryByText(/unavailable or has expired/i)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry preparation' })).toBeNull();
  expect(mocks.prepare).toHaveBeenCalledTimes(1);
});

it('recovers the prior request before preparing anything new and rejects mismatched recovery evidence', async () => {
  mocks.candidate.mockResolvedValue({ requestId: 'saved-id', reviewId: 'saved-review' });
  startPreparation();
  await screen.findByText(/earlier preparation still needs review/);
  expect(mocks.prepare).not.toHaveBeenCalled();
  mocks.read.mockResolvedValueOnce({ data: prepared({ request_id: 'saved-id', start_date: startDate, end_date: startDate }) });
  mocks.exact.mockImplementationOnce(() => { throw new Error('Mismatch'); });
  fireEvent.click(screen.getByRole('button', { name: 'Find saved export' }));
  await screen.findByText(/status is unknown/i);
  expect(mocks.exact).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: 'Download CSV' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry preparation' })).toBeNull();
});

it('distinguishes a missing saved export from confirmed preparation and requires exact review', async () => {
  const candidate = { requestId: 'saved-id', reviewId: 'saved-review' };
  mocks.candidate.mockResolvedValue(candidate);
  const missing = { status: 404, data: { error: { code: 'audit_export_unavailable' } } };
  mocks.read.mockRejectedValueOnce(missing);
  render(<AuditExportAction />);
  fireEvent.click(screen.getByRole('button', { name: 'Prepare audit export' }));
  fireEvent.click(screen.getByRole('button', { name: 'Find saved export' }));
  await screen.findByRole('button', { name: 'Acknowledge unavailable export' });
  expect(screen.getByLabelText('From (UTC)')).toBeDisabled();
  expect(screen.getByLabelText('Through (UTC)')).toBeDisabled();
  expect(screen.getByText(/does not confirm whether the export was prepared/)).toBeVisible();
  expect(mocks.exact).toHaveBeenCalledWith(missing, candidate.reviewId);
  expect(mocks.prepare).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Download CSV' })).toBeNull();
});

it('keeps a confirmed request read-only through a transient failure and requires an explicit new preparation after expiry', async () => {
  const original = await openPreparedExport();
  mocks.read.mockRejectedValueOnce({ status: 0 });
  fireEvent.click(screen.getByRole('button', { name: 'Check saved export' }));
  await screen.findByText(/status is unknown/);
  expect(screen.queryByRole('button', { name: 'Retry preparation' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Prepare export' })).toBeNull();
  mocks.read.mockRejectedValueOnce({ status: 404, data: { error: { code: 'audit_export_unavailable' } } });
  fireEvent.click(screen.getByRole('button', { name: 'Check saved export' }));
  const prepare = await screen.findByRole('button', { name: 'Prepare export' });
  expect(screen.getByLabelText('From (UTC)')).toBeEnabled();
  expect(mocks.prepare).toHaveBeenCalledTimes(1);
  fireEvent.click(prepare);
  await screen.findByRole('button', { name: 'Download CSV' });
  expect(mocks.prepare).toHaveBeenCalledTimes(2);
  expect(mocks.prepare.mock.calls[1][0].request_id).not.toBe(original.request_id);
});

it('offers review only after confirming the exact request and dates, with no automatic file download', async () => {
  const candidate = { requestId: 'saved-id', reviewId: 'saved-review' };
  mocks.candidate.mockResolvedValue(candidate);
  const response = { data: prepared({ request_id: candidate.requestId, start_date: startDate, end_date: startDate }) };
  mocks.read.mockResolvedValueOnce(response);
  render(<AuditExportAction />);
  fireEvent.click(screen.getByRole('button', { name: 'Prepare audit export' }));
  fireEvent.click(screen.getByRole('button', { name: 'Find saved export' }));
  await screen.findByRole('button', { name: 'Acknowledge saved export' });
  expect(mocks.exact).toHaveBeenCalledWith(response, candidate.reviewId);
  expect(mocks.prepare).not.toHaveBeenCalled();
  expect(mocks.download).not.toHaveBeenCalled();
});

it('prepares and checks the original request, then downloads the two governed columns', async () => {
  const input = await openPreparedExport();
  const receipt = prepared(input);
  expect(input).toEqual({ request_id: expect.any(String), start_date: startDate, end_date: startDate });
  mocks.read.mockResolvedValueOnce({ data: receipt });
  fireEvent.click(screen.getByRole('button', { name: 'Check saved export' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Download CSV' })).toBeEnabled());
  expect(mocks.read).toHaveBeenCalledWith({ request_id: input.request_id }, { signal: expect.any(AbortSignal) });
  mocks.download.mockResolvedValueOnce({ data: { receipt, events: [{ occurred_at: occurredAt, event_type: exportableKind }] } });
  fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
  await waitFor(() => expect(clickLink).toHaveBeenCalledTimes(1));
  expect(await blobText(saveBlob.mock.calls[0][0])).toBe(`occurred_at,event_type\r\n${occurredAt},${exportableKind}`);
});

it('does not publish an unexpected export event type', async () => {
  const input = await openPreparedExport();
  mocks.download.mockResolvedValueOnce({ data: { receipt: prepared(input), events: [{ occurred_at: occurredAt, event_type: 'synthetic.unknown_event' }] } });
  fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
  await screen.findByText('The file could not be downloaded. Check the saved request.');
  expect(saveBlob).not.toHaveBeenCalled();
});

it('drops a pending download after its access token changes', async () => {
  const input = await openPreparedExport();
  let complete;
  mocks.download.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  const download = screen.getByRole('button', { name: 'Download CSV' });
  fireEvent.click(download);
  expect(download).toBeDisabled();
  mocks.token = 'new-token';
  await act(async () => complete({ data: { receipt: prepared(input), events: [{ occurred_at: occurredAt, event_type: exportableKind }] } }));
  expect(saveBlob).not.toHaveBeenCalled();
});
