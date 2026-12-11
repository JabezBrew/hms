import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';

import { apiClient } from '@/lib/api-client';
import { __resetV2ApiClientForTests, configureV2ApiClient } from '@/lib/api/v2/client';
import ReferralSent from '../ReferralSent';

const referralId = '70000000-0000-4000-8000-000000000001';
const patientId = '70000000-0000-4000-8000-000000000002';
const createdAt = '2026-12-10T08:00:00Z';
const dueAt = '2026-12-10T20:00:00.000Z';
const originalRuntimeConfig = window.__HMS_RUNTIME_CONFIG__;

afterEach(() => {
  cleanup();
  __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = originalRuntimeConfig;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openSlaPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/referrals/sent']}>
        <ReferralSent />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'View Details' }));
  const detail = screen.getByRole('dialog');
  const heading = await within(detail).findByRole('heading', { name: 'SLA Status' });
  return heading.parentElement;
}

it.each([
  ['on_track', 310, false, 'On track', 'Remaining:', '310 min'],
  ['due_soon', 25, false, 'Due soon', 'Remaining:', '25 min'],
  ['breached', -12, true, 'Breached', 'Overdue:', '12 min'],
  ['breached', 0, true, 'Breached', 'Overdue:', 'Less than 1 min'],
])('renders the Rust %s SLA at %s minutes from the deadline', async (
  riskLevel, dueInMinutes, breached, riskText, timeLabel, timeText,
) => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  configureV2ApiClient({ getAccessToken: () => 'synthetic', getFacilityCode: () => 'QA' });
  const endpoint = `/api/v2/referrals/${referralId}/sla-state`;
  const payloads = {
    '/api/v2/referrals': {
      data: [{
        id: referralId, patient_id: patientId, patient_display_name: 'Synthetic Patient',
        status: 'accepted', priority: 'urgent', to_service: 'Cardiology',
        sla_due_at: dueAt, created_at: createdAt,
      }],
    },
    '/api/v2/referrals/sla-dashboard': { data: { risk_summary: { breached: 0 } } },
    [endpoint]: {
      data: {
        referral_id: referralId, status: 'accepted', sla_due_at: dueAt,
        breached, due_in_minutes: dueInMinutes, risk_level: riskLevel,
      },
    },
  };
  const fetch = vi.fn((url) => {
    const payload = payloads[new URL(url).pathname];
    return Promise.resolve(new Response(JSON.stringify(payload), {
      status: payload ? 200 : 404,
      headers: { 'content-type': 'application/json' },
    }));
  });
  vi.stubGlobal('fetch', fetch);

  const panel = await openSlaPanel();
  expect(fetch).toHaveBeenCalledWith(`http://localhost${endpoint}`, expect.objectContaining({ method: 'GET' }));
  expect(within(panel).getByText(riskText)).toBeVisible();
  expect(within(panel).getByText(timeLabel).parentElement).toHaveTextContent(timeText);
  expect(panel.querySelector('time')).toHaveAttribute('datetime', dueAt);
  expect(within(panel).queryByText('Consumed:')).toBeNull();
});

it('preserves the legacy risk band, consumed percentage and remaining hours', async () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'legacy' };
  vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
    if (path === '/referrals/sent/') {
      return {
        referrals: [{
          id: referralId, patient: patientId, patient_name: 'Synthetic Patient',
          referral_number: 'Synthetic', status: 'accepted', priority: 'urgent',
          referred_to_department: 'Cardiology', created_at: createdAt,
        }],
      };
    }
    if (path === '/referrals/sla-dashboard/') return { risk_summary: { breached: 0 } };
    return { sla_state: { risk_band: 'amber', consumed_percent: 62, remaining_hours: 3, deadline_at: dueAt } };
  });

  const panel = await openSlaPanel();
  expect(within(panel).getByText('amber')).toBeVisible();
  expect(within(panel).getByText('62%')).toBeVisible();
  expect(within(panel).getByText('3h')).toBeVisible();
  expect(panel.querySelector('time')).toHaveAttribute('datetime', dueAt);
});
