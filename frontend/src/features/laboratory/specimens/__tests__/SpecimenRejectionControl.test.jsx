import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SpecimenRejectionControl } from '../SpecimenRejectionControl';

const mocks = vi.hoisted(() => ({
  reject: vi.fn(),
  admitted: vi.fn(),
  live: vi.fn(),
  success: vi.fn(),
}));
vi.mock('../rejectionApi', () => ({ rejectLaboratorySpecimen: mocks.reject }));
vi.mock('../../ordered-definition/readScope', () => ({ observationAdmitted: mocks.admitted }));
vi.mock('@/shared/hooks/useScopedNotifications', () => ({
  useScopedNotifications: () => () => ({ isCurrent: mocks.live, success: mocks.success }),
}));

const order = { id: 'order', patient_id: 'patient' };
const specimen = { id: 'specimen', order_id: order.id, patient_id: order.patient_id, status: 'collected' };

function open(onResolved = vi.fn()) {
  render(<SpecimenRejectionControl specimen={specimen} order={order} onResolved={onResolved} />);
  fireEvent.click(screen.getByRole('button', { name: 'Reject specimen' }));
  return onResolved;
}

describe('specimen rejection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.admitted.mockReturnValue(true);
    mocks.live.mockReturnValue(true);
  });

  it('writes only the exact specimen with a required reviewed reason', async () => {
    mocks.reject.mockResolvedValueOnce({ ...specimen, status: 'rejected' });
    const onResolved = open();
    const submit = screen.getByRole('alertdialog').querySelector('button[type=submit]');
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: '  Synthetic reason  ' } });
    fireEvent.click(submit);
    await waitFor(() => expect(onResolved).toHaveBeenCalledOnce());
    expect(mocks.reject).toHaveBeenCalledWith(specimen, 'Synthetic reason');
    expect(mocks.success).toHaveBeenCalledWith('Specimen rejected');
  });

  it('keeps the exact reason for an explicit retry after an uncertain outcome', async () => {
    mocks.reject.mockRejectedValueOnce(new Error('Unknown outcome')).mockResolvedValueOnce({ ...specimen, status: 'rejected' });
    const onResolved = open();
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Synthetic reason' } });
    fireEvent.click(screen.getByRole('alertdialog').querySelector('button[type=submit]'));
    await screen.findByRole('alert');
    expect(screen.getByLabelText('Reason')).toBeDisabled();
    expect(mocks.reject).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Retry rejection' }));
    await waitFor(() => expect(onResolved).toHaveBeenCalledOnce());
    expect(mocks.reject.mock.calls).toEqual([[specimen, 'Synthetic reason'], [specimen, 'Synthetic reason']]);
  });
});
