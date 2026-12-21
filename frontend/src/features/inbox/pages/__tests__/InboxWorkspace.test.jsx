import { fireEvent, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { referralRoutes } from '@/features/referrals/routes';
import { inboxRoutes } from '../../routes';
import { useInboxItems, useInboxCounts } from '@/features/inbox/hooks';

const session = vi.hoisted(() => ({}));
vi.mock('@/lib/auth', () => ({ useAuth: () => session }));
vi.mock('@/hooks/useSystemQueries', () => ({ useSystemCapabilities: () => session.deployment }));
vi.mock('@/features/referrals/pages/ReferralInbox', () => ({ default: () => <h1>Received queue</h1> }));
vi.mock('@/features/referrals/pages/ReferralSent', () => ({ default: () => <h1>Sent queue</h1> }));
vi.mock('@/features/laboratory/pages/LabResultsPage', () => ({
  default: ({ tabParam }) => <h1>Results using {tabParam}</h1>,
}));
vi.mock('@/features/admissions/advisory/AdmissionAdvisoryInbox', () => ({
  default: () => <h2>Admission follow-up</h2>,
}));
vi.mock('@/features/auth/useAuthScope', () => ({ useAuthScope: () => 'workspace' }));
vi.mock('@/features/inbox/hooks', () => ({
  inboxKeys: { list: () => ['list'], counts: () => ['counts'] },
  useInboxItems: vi.fn(() => ({ data: { results: [] } })),
  useInboxCounts: vi.fn(() => ({})),
  useMarkInboxRead: () => ({}),
}));

const original = window.__HMS_RUNTIME_CONFIG__;
beforeEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  session.user = {
    id: 'synthetic', role: 'doctor',
    adminAccess: { capabilities: ['patient.demographics.view', 'notification.view', 'clinical_documentation.view',
      'laboratory.order.manage', 'referral.manage', 'system.deployment_capabilities.view'] },
    accessContext: {
      active_profile: 'hospital', facility_id: 'synthetic',
      features: ['dashboards', 'patients', 'encounters', 'referrals', 'laboratory'],
      patient_visibility: ['demographics', 'full_clinical'],
    },
  };
  session.deployment = { data: { features: { referrals: true, laboratory: true, dashboards: true } } };
});
afterEach(() => {
  vi.clearAllMocks();
  window.__HMS_RUNTIME_CONFIG__ = original;
});

function Location() {
  const location = useLocation();
  return <output>{location.pathname}{location.search}</output>;
}

function openInbox(path) {
  render(<MemoryRouter initialEntries={[path]}>
    <Location />
    <Suspense fallback={null}>
      <Routes>
        {[...inboxRoutes, ...referralRoutes].map(({ component: Page, props, path: routePath }) => (
          <Route path={routePath} key={routePath} element={<Page {...props} />} />
        ))}
        <Route path="/feature-unavailable" element={<h1>Unavailable</h1>} />
      </Routes>
    </Suspense>
  </MemoryRouter>);
}

it('navigates between inbox queues and preserves the result filter namespace', async () => {
  openInbox('/inbox');
  expect(await screen.findByRole('link', { name: 'Tasks & Alerts' })).toHaveAttribute('aria-current', 'page');
  fireEvent.click(screen.getByRole('link', { name: 'Referrals' }));
  expect(await screen.findByText('Received queue')).toBeVisible();
  expect(screen.getByText('/inbox?tab=referrals')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'Lab Results' }));
  expect(await screen.findByText('Results using resultsView')).toBeVisible();
  expect(screen.getByText('/inbox?tab=results')).toBeVisible();
  expect(screen.queryByText('Received queue')).toBeNull();
});

it('retains an inbound referral selection only in its own queue without fetching alerts', async () => {
  openInbox('/referrals/inbox?referral=target');
  expect(await screen.findByText('Received queue')).toBeVisible();
  expect(screen.getByText('/referrals/inbox?referral=target')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'Sent' }));
  expect(await screen.findByText('Sent queue')).toBeVisible();
  expect(screen.getByText('/referrals/sent')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Sent' })).toHaveAttribute('aria-current', 'page');
  expect(useInboxItems).not.toHaveBeenCalled();
});

it('hides queues for missing user grants and disabled deployment features', async () => {
  session.user.adminAccess.capabilities = ['notification.view'];
  session.deployment.data.features.laboratory = false;
  openInbox('/inbox');
  expect(await screen.findByRole('heading', { name: 'Inbox' })).toBeVisible();
  expect(screen.queryByRole('link', { name: 'Referrals' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Lab Results' })).toBeNull();
});

it.each(['referrals', 'results'])('does not mount an unavailable %s queue through a tab link', async tab => {
  session.deployment = { data: { features: { referrals: false, laboratory: false } } };
  openInbox('/inbox?tab=' + tab);
  expect(await screen.findByText('Unavailable')).toBeVisible();
  expect(useInboxItems).not.toHaveBeenCalled();
});

it('does not issue notification reads when only authorized for admission follow-up', async () => {
  session.user.adminAccess.capabilities = ['patient.demographics.view', 'clinical_documentation.view', 'admission.manage'];
  session.user.accessContext.features = ['admissions', 'patients', 'encounters'];
  openInbox('/inbox');
  expect(await screen.findByText('Admission follow-up')).toBeVisible();
  expect(useInboxItems).not.toHaveBeenCalled();
  expect(useInboxCounts).not.toHaveBeenCalled();
});
