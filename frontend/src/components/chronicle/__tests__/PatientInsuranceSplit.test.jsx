import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import PatientInsuranceSlideOver from '../PatientInsuranceSlideOver';

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { role: 'billing' } }) }));
vi.mock('@/features/billing/hooks', () => ({
  usePatientInsurance: () => ({ data: [{ id: 'synthetic', plan_name: 'Test plan', is_active: true }] }),
  useDeletePatientInsurance: () => ({}),
  useCreatePatientInsurance: () => ({}),
  useUpdatePatientInsurance: () => ({}),
  useInsuranceProviders: () => ({}),
  useInsurancePlans: () => ({}),
}));

it('keeps the chart interactive beside insurance and closes only the topmost layer', async () => {
  const ev = userEvent.setup();
  const close = vi.fn();
  render(<>
    <button type="button">Expand chart history</button>
    <PatientInsuranceSlideOver open onClose={close} patient={{ id: 'synthetic', name: 'Synthetic' }} />
  </>);

  const panel = screen.getByRole('dialog', { name: 'Insurance' });
  expect(panel).toHaveAttribute('data-chronicle-split');
  const chart = screen.getByRole('button', { name: 'Expand chart history' });
  await ev.click(chart);
  await ev.keyboard('{Escape}');
  expect(chart).toHaveFocus();
  expect(close).not.toHaveBeenCalled();

  const edit = screen.getByRole('button', { name: 'Edit insurance' });
  await ev.click(edit);
  const form = screen.getByRole('dialog', { name: 'Edit Insurance' });
  expect(form).toHaveAttribute('data-chronicle-split');
  expect(panel).toHaveAttribute('inert');
  await ev.keyboard('{Escape}');
  expect(form).not.toBeInTheDocument();
  expect(panel).not.toHaveAttribute('inert');
  expect(edit).toHaveFocus();
  expect(close).not.toHaveBeenCalled();

  await ev.click(screen.getByRole('button', { name: 'Delete insurance' }));
  const confirmation = screen.getByRole('alertdialog');
  expect(confirmation).not.toHaveAttribute('data-chronicle-split');
  await ev.keyboard('{Escape}');
  await waitFor(() => expect(confirmation).not.toBeInTheDocument());
  expect(close).not.toHaveBeenCalled();
  await ev.click(screen.getByRole('heading', { name: 'Insurance' }));
  await ev.keyboard('{Escape}');
  expect(close).toHaveBeenCalledTimes(1);
});
