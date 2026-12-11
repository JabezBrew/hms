import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { order } from '@/features/laboratory/ordered-definition/__tests__/fixtures';
import LabTechnicianDashboard from '../LabTechnicianDashboard';

const doubles = vi.hoisted(() => ({ collected: null, historical: null, start: vi.fn() }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/features/laboratory/ordered-definition/readScope', () => ({ useObservationScope: () => ({ rust: false }) }));
vi.mock('@/features/laboratory/verification/VerificationFlow', () => ({ VerificationFlowProvider: ({ children }) => children }));
vi.mock('@/features/laboratory/specimens/SpecimenReceiptAction', () => ({ SpecimenReceiptAction: () => null }));
vi.mock('../LabResultEntrySlideOver', () => ({ LabResultEntrySlideOver: ({ open }) => open && <h2>Enter Lab Results</h2> }));
vi.mock('../SpecimenCollectionDialog', () => ({ default: () => null }));
vi.mock('@/features/laboratory/hooks', () => ({
  useLabOrders: ({ status }) => {
    const result = { collected: doubles.collected, processing: doubles.historical }[status];
    return { data: { results: result ? [result] : [], count: result ? 1 : 0 } };
  },
  usePaginatedLabResults: () => ({ data: { results: [], count: 0 } }),
  useCollectLabOrder: () => ({}),
  useBulkVerifyLabResults: () => ({}),
  useStartProcessingLabOrder: () => ({ mutateAsync: doubles.start }),
}));

const runtime = window.__HMS_RUNTIME_CONFIG__;
afterEach(() => {
  cleanup();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
  doubles.start.mockReset();
});

function mount(apiMode, tab) {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode };
  const fixture = { ...order(), order_number: 'LAB-01', patient_name: 'Synthetic patient', created_at: '2026-05-01T08:00:00Z' };
  doubles.collected = { ...fixture, status: 'collected', v2_status: 'specimen_collected' };
  doubles.historical = { ...fixture, status: 'processing', v2_status: 'result_entered' };
  render(<MemoryRouter initialEntries={[`/laboratory/dashboard?tab=${tab}`]}><LabTechnicianDashboard /></MemoryRouter>);
}

it.each([
  ['collected', /^Collected/],
  ['processing', /^Result Entry/],
])('opens Rust result entry directly from the %s bucket', async (tab, label) => {
  mount('rust-v2', tab);
  expect(screen.getByRole('tab', { name: label })).toHaveAttribute('aria-selected', 'true');
  expect(screen.queryByRole('button', { name: 'Start Processing' })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Enter Results' }));
  expect(screen.getByRole('heading', { name: 'Enter Lab Results' })).toBeInTheDocument();
  expect(doubles.start).not.toHaveBeenCalled();
});

it('retains the legacy Start Processing action for collected orders', () => {
  mount('legacy', 'collected');
  expect(screen.getByRole('button', { name: 'Start Processing' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Enter Results' })).not.toBeInTheDocument();
});
