import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuditExportAction } from './AuditExportAction';

const mocks = vi.hoisted(() => ({ prepare: vi.fn(), read: vi.fn(), download: vi.fn(), token: 'test-token' }));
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
vi.mock('@/lib/api/v2/writeUncertainty', () => ({ auditExportRecoveryCandidate: async () => null }));
vi.mock('@/features/auth/clock', () => ({ tokenClaims: () => ({ auth_time: 1797508800 }) }));
vi.mock('@/shared/lib/serverClock', () => ({ serverClock: () => ({ remaining: () => 60_000 }) }));

const occurredAt = '2026-12-10T07:00:00Z';
const startDate = '2026-12-10';
const exportableKind = 'admin.staff.created';
let saveBlob;
let clickLink;

function prepared(input) {
  return { ...input, prepared_at: '2026-12-10T08:00:00Z', expires_at: '2026-12-10T08:15:00Z', event_count: 1 };
}

async function openPreparedExport() {
  render(<AuditExportAction />);
  fireEvent.click(screen.getByRole('button', { name: 'Prepare audit export' }));
  fireEvent.change(screen.getByLabelText('From (UTC)'), { target: { value: startDate } });
  fireEvent.change(screen.getByLabelText('Through (UTC)'), { target: { value: startDate } });
  fireEvent.click(screen.getByRole('button', { name: 'Prepare export', exact: true }));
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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
