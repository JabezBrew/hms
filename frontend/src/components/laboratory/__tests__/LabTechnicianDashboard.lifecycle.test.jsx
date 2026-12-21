import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { order, result } from '@/features/laboratory/ordered-definition/__tests__/fixtures';
import LabTechnicianDashboard from '../LabTechnicianDashboard';

const doubles = vi.hoisted(() => ({ collected: [], verify: [], historical: null, start: vi.fn() }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/features/laboratory/ordered-definition/readScope', () => ({ useObservationScope: () => ({ rust: false }) }));
vi.mock('@/features/laboratory/verification/VerificationFlow', () => ({ VerificationFlowProvider: ({ children }) => children, OrderVerificationAction: () => null }));
vi.mock('@/features/laboratory/specimens/SpecimenReceiptAction', () => ({ SpecimenReceiptAction: () => null }));
vi.mock('../LabResultEntrySlideOver', () => ({ LabResultEntrySlideOver: ({ open, order, onClose }) => open && (
  <section aria-label="Result entry">
    <h2>Enter Lab Results</h2>
    <p>Entering {order.order_number}</p>
    <button type="button" onClick={onClose}>Close</button>
  </section>
) }));
vi.mock('../SpecimenCollectionDialog', () => ({ default: () => null }));
vi.mock('@/features/laboratory/hooks', () => ({
  useLabOrders: ({ status }) => {
    const results = { collected: doubles.collected, processing: [doubles.historical] }[status] || [];
    return { data: { results, count: results.length } };
  },
  usePaginatedLabResults: () => ({ data: { results: doubles.verify, count: doubles.verify.length } }),
  useCollectLabOrder: () => ({}),
  useBulkVerifyLabResults: () => ({}),
  useStartProcessingLabOrder: () => ({ mutateAsync: doubles.start }),
}));

const runtime = window.__HMS_RUNTIME_CONFIG__;
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
  doubles.start.mockReset();
});

function mount(apiMode, tab, size = 1, overrides = {}) {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode };
  const fixture = { ...order(), order_number: 'LAB-01', patient_name: 'Synthetic patient', created_at: '2026-05-01T08:00:00Z' };
  doubles.collected = Array.from({ length: size }, (_, index) => {
    const id = `28282828-0000-4000-8000-${String(index + 1).padStart(12, '0')}`;
    return { ...fixture, id, order_number: `LAB-${index + 1}`, status: 'collected', v2_status: 'specimen_collected',
      specimens: fixture.specimens.map(specimen => ({ ...specimen, order_id: id })) };
  });
  doubles.verify = doubles.collected.map(row => ({ ...result(), ...overrides, order_id: row.id, order_number: row.order_number }));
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

it.each(['collected', 'verify'])('windows oversized %s worklists and preserves the server order', tab => {
  // Supply the layout measurement jsdom lacks. The TanStack virtualizer is real.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(246);
  mount('rust-v2', tab, 80);
  const cards = screen.getAllByRole('article');
  expect(cards.length).toBeGreaterThan(1);
  expect(cards.length).toBeLessThan(40);
  cards.forEach((card, index) => {
    expect(card.parentElement).toHaveAttribute('data-index', String(index));
    expect(card).toHaveTextContent(`#LAB-${index + 1}`);
  });
});

it('keeps all four worklist counts visible even when stages have no records', async () => {
  mount('rust-v2', 'ordered', 0);
  expect(screen.getAllByRole('tab')).toHaveLength(4);
  expect(screen.getByRole('tab', { name: /Awaiting Collection 0/ })).toBeVisible();
  const pending = screen.getByRole('tab', { name: /Pending Verification 0/ });
  await userEvent.click(pending);
  expect(pending).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByText('No results pending verification')).toBeVisible();
});

it('keeps the selected order stable while the worklist and keyboard tabs stay interactive', async () => {
  const user = userEvent.setup();
  mount('rust-v2', 'collected', 2);
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  const [first, second] = screen.getAllByRole('button', { name: 'Enter Results' });
  await user.click(first);
  expect(second).toHaveAttribute('aria-disabled', 'true');
  await user.click(second);
  expect(screen.getByText('Entering LAB-1')).toBeVisible();
  await user.click(screen.getByRole('tab', { name: /^Collected/ }));
  await user.keyboard('{ArrowLeft}');
  expect(screen.getByRole('tab', { name: /^Awaiting Collection/ })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByText('Entering LAB-1')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('region', { name: 'Result entry' })).toBeNull();
});

it('marks server-confirmed critical readings with text and an icon even without a legacy flag', () => {
  mount('rust-v2', 'verify', 1, { is_critical: true });
  const critical = screen.getByText('Critical');
  expect(critical).toBeVisible();
  expect(critical.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
});
