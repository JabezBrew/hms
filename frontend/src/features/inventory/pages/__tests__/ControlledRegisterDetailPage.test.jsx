import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import ControlledRegisterDetailPage from '../ControlledRegisterDetailPage';

const entries = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api/v2/runtime', () => ({ isRustV2ApiMode: () => true }));
vi.mock('@/features/inventory/hooks', () => ({
  useControlledRegister: () => ({
    data: { item_name: 'Synthetic item', location_name: 'Test pharmacy', current_balance: 9, unit_of_measure: 'ampoule' },
  }),
  useControlledRegisterEntries: entries,
  useControlledDiscrepancies: () => ({ ready: true }),
}));
vi.mock('@/components/inventory/ControlledSubstanceForms', () => ({
  ControlledDispenseForm: () => null,
  ControlledCountForm: () => null,
  WastageForm: () => null,
}));

function mount() {
  render(
    <MemoryRouter initialEntries={['/inventory/controlled/example']}>
      <Routes>
        <Route path="/inventory/controlled/:id" element={<ControlledRegisterDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(cleanup);

it('keeps signed Rust ledger changes and reports unavailable dates without inventing an audit history', () => {
  entries.mockReturnValue({ data: { count: 3, results: [
    { entry_number: 3, entry_type: 'count', quantity: -3, balance_before: 12, balance_after: 9, witness_user_id: 'opaque-witness' },
    { entry_number: 2, entry_type: 'reconciliation', quantity: 2, balance_before: 10, balance_after: 12 },
    { entry_number: 1, entry_type: 'count', quantity: 0, balance_before: 10, balance_after: 10 },
  ] } });
  mount();
  const table = within(screen.getByRole('table', { name: 'Register entries' }));
  expect(table.getByText('-3')).toBeInTheDocument();
  expect(table.getByText('+2')).toBeInTheDocument();
  expect(table.getByText('0')).toBeInTheDocument();
  expect(table.getByText('Recorded')).toBeInTheDocument();
  expect(table.queryByText('opaque-witness')).not.toBeInTheDocument();
  expect(screen.queryByText('Never')).not.toBeInTheDocument();
  expect(screen.getByText('Unavailable')).toBeInTheDocument();
});

it('distinguishes a failed ledger read from an empty ledger and retries only the read', () => {
  const refetch = vi.fn();
  entries.mockReturnValue({ isError: true, refetch });
  mount();
  expect(screen.getByRole('alert')).toHaveTextContent('Register entries unavailable');
  expect(screen.queryByText('No entries recorded')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(refetch).toHaveBeenCalledTimes(1);
});
