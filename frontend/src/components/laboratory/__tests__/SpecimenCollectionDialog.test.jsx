import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SpecimenCollectionDialog } from '../SpecimenCollectionDialog';

const calls = vi.hoisted(() => ({ create: vi.fn(), collect: vi.fn() }));
vi.mock('@/features/laboratory/hooks', () => ({
  useCreateLabSpecimen: () => ({ mutateAsync: calls.create, isPending: false }),
  useCollectLabOrder: () => ({ mutateAsync: calls.collect, isPending: false }),
}));

const runtime = window.__HMS_RUNTIME_CONFIG__;
const order = { id: 'synthetic-order', order_number: 'LAB-01' };

beforeEach(() => vi.resetAllMocks());
afterEach(() => {
  cleanup();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

async function choose(user, field, option) {
  const control = screen.getByRole('combobox', { name: field });
  control.focus();
  await user.keyboard('{ArrowDown}');
  await user.click(screen.getByRole('option', { name: option }));
}

it('records only the native collection fields with one command', async () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  const user = userEvent.setup();
  render(<SpecimenCollectionDialog open order={order} onOpenChange={vi.fn()} />);

  expect(screen.queryByLabelText(/Container Type|Collection Time|Collection Site|Volume Collected/)).not.toBeInTheDocument();
  expect(screen.getByText('Collection time is recorded when you save.')).toBeInTheDocument();
  await choose(user, /Specimen Type/, 'Blood');
  await user.click(screen.getByRole('button', { name: 'Collect Specimen' }));
  expect(calls.create).toHaveBeenCalledExactlyOnceWith({ order: order.id, specimen_type: 'blood' });
  expect(calls.collect).not.toHaveBeenCalled();
});

it('preserves legacy collection fields and the order transition', async () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'legacy' };
  const user = userEvent.setup();
  render(<SpecimenCollectionDialog open order={order} onOpenChange={vi.fn()} />);

  await choose(user, /Specimen Type/, 'Blood');
  await choose(user, /Container Type/, 'Lavender Top (EDTA)');
  const localTime = '2026-08-20T08:30';
  fireEvent.change(screen.getByLabelText(/Collection Time/), { target: { value: localTime } });
  await user.type(screen.getByLabelText('Collection Site'), 'Synthetic site');
  await user.type(screen.getByLabelText('Volume Collected'), '5 mL');
  await user.click(screen.getByRole('button', { name: 'Collect Specimen' }));
  expect(calls.create).toHaveBeenCalledExactlyOnceWith({
    order: order.id,
    specimen_type: 'blood',
    container_type: 'lavender_top',
    collection_site: 'Synthetic site',
    volume_collected: '5 mL',
    collected_at: new Date(localTime).toISOString(),
  });
  expect(calls.collect).toHaveBeenCalledExactlyOnceWith(order.id);
});
