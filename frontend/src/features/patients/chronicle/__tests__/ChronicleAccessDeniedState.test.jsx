import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ChronicleAccessDeniedState } from '../ChronicleAccessDeniedState';

it('keeps prior chart identity out of both the V2 denial and emergency request dialog', () => {
  const props = {
    patientName: 'Synthetic stale chart',
    patient: { local_data: { medical_record_number: 'STALE-TEST' } },
    rustV2Mode: true,
    canRequestBreakGlass: true,
    onBreakGlassOpenChange: vi.fn(),
    onBreakGlassReasonChange: vi.fn(),
    breakGlassReason: '',
  };
  const view = render(<ChronicleAccessDeniedState {...props} isBreakGlassOpen={false} />);
  expect(screen.getByRole('button', { name: 'Request Break-Glass Access' })).toBeInTheDocument();
  expect(screen.queryByText(/Synthetic stale chart|STALE-TEST/)).not.toBeInTheDocument();

  view.rerender(<ChronicleAccessDeniedState {...props} isBreakGlassOpen />);
  expect(screen.getByRole('dialog', { name: 'Emergency clinical access' })).toBeInTheDocument();
  expect(screen.getByLabelText('Current password')).toBeInTheDocument();
  expect(screen.queryByText(/Synthetic stale chart|STALE-TEST/)).not.toBeInTheDocument();
});
