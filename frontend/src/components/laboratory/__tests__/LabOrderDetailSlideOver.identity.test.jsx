import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clockToken } from '@/features/auth/__tests__/clock-fixtures';
import { createClockHarness, json } from '@/features/laboratory/ordered-definition/__tests__/clockHarness';
import { ids, order } from '@/features/laboratory/ordered-definition/__tests__/fixtures';
import LabOrderDetailSlideOver from '../LabOrderDetailSlideOver';

vi.mock('@/hooks/websocket/useRustRealtime', () => ({ useRustRealtime: () => {} }));
vi.mock('../CancelOrderDialog', () => ({ CancelOrderDialog: () => null }));
vi.mock('../SpecimenCollectionDialog', () => ({ SpecimenCollectionDialog: () => null }));
vi.mock('../LabResultEntrySlideOver', () => ({ LabResultEntrySlideOver: () => null }));

let harness;
let detail;

beforeEach(async () => {
  detail = order();
  detail.status = 'verified';
  detail.order_tests[0].result = { id: ids[3], status: 'verified', verified_at: '2026-05-01T10:30:00Z' };
  harness = await createClockHarness((_url, options) => {
    if (options.method !== 'GET') throw new Error('Unexpected mutation');
    return json(detail);
  });
  const token = clockToken({ ordinary: true });
  token.user.permissions.push('laboratory.order.manage');
  await harness.replaceToken(token);
});

afterEach(() => {
  cleanup();
  harness.dispose();
});

function mount() {
  render(<LabOrderDetailSlideOver open orderId={ids[0]} />, { wrapper: harness.Wrapper });
}

it('keeps identity in the header and shows actual specimen and verification events', async () => {
  mount();
  const timeline = await screen.findByRole('list');
  const header = within(screen.getByRole('banner'));
  expect(header.getByText(/MRN/)).toHaveTextContent(detail.patient_code);
  expect(header.getByText(/Order /, { selector: 'p' })).toHaveTextContent(detail.id);
  expect(timeline).not.toHaveTextContent('Created');
  expect(timeline).toHaveTextContent('Specimen collected');
  expect(timeline).toHaveTextContent('Synthetic recorded definition verified');
  expect(Array.from(timeline.querySelectorAll('time'), time => time.dateTime)).toEqual([
    detail.ordered_at, detail.specimens[0].collected_at, detail.order_tests[0].result.verified_at,
  ]);
  expect(screen.getByText('Current status: Completed')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Reject specimen' }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Existing results remain on record');
  expect(screen.getByRole('alertdialog')).toHaveTextContent(detail.patient_code);
});

it.each(['received', 'rejected', 'unrelated order', 'unrelated patient', 'wrong detail', 'duplicate', 'missing permission'])(
  'withholds rejection for %s',
  async scenario => {
    const specimen = detail.specimens[0];
    if (scenario === 'wrong detail') detail.id = ids[6];
    else if (scenario === 'duplicate') detail.specimens.push({ ...specimen });
    else if (scenario === 'unrelated order') specimen.order_id = ids[6];
    else if (scenario === 'unrelated patient') specimen.patient_id = ids[7];
    else if (scenario === 'missing permission') await harness.replaceToken();
    else specimen.status = scenario;
    mount();
    if (['duplicate', 'wrong detail', 'unrelated order', 'unrelated patient'].includes(scenario)) {
      await screen.findByRole('alert');
      expect(screen.queryByText(/MRN/)).not.toBeInTheDocument();
    } else {
      await screen.findByText('Current status: Completed');
    }
    expect(screen.queryByRole('button', { name: 'Reject specimen' })).not.toBeInTheDocument();
  },
);
