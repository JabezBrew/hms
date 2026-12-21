import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { PageMetaProvider } from '@/shared/hooks/usePageMeta';
import { ChronicleAccessDeniedState } from '../ChronicleAccessDeniedState';

function Wrapper({ children }) {
  return (
    <MemoryRouter initialEntries={['/patients/synthetic/chronicle']}>
      <PageMetaProvider>
        <Routes>
          <Route path="/patients/:id/chronicle" element={children} />
          <Route path="/patients" element={<h1>Patient Directory</h1>} />
        </Routes>
      </PageMetaProvider>
    </MemoryRouter>
  );
}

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
  const view = render(<ChronicleAccessDeniedState {...props} isBreakGlassOpen={false} />, { wrapper: Wrapper });
  expect(screen.getByRole('button', { name: 'Request Break-Glass Access' })).toBeInTheDocument();
  expect(screen.queryByText(/Synthetic stale chart|STALE-TEST/)).not.toBeInTheDocument();

  view.rerender(<ChronicleAccessDeniedState {...props} isBreakGlassOpen />);
  expect(screen.getByRole('dialog', { name: 'Emergency clinical access' })).toBeInTheDocument();
  expect(screen.getByLabelText('Current password')).toBeInTheDocument();
  expect(screen.queryByText(/Synthetic stale chart|STALE-TEST/)).not.toBeInTheDocument();
});

it('returns directly to the directory without making an emergency request', async () => {
  const user = userEvent.setup();
  const request = vi.fn();
  render(<ChronicleAccessDeniedState rustV2Mode canRequestBreakGlass onBreakGlassOpenChange={request} />, { wrapper: Wrapper });
  expect(screen.getByText(/if required, your care team assignment/)).toBeVisible();
  await user.click(screen.getByRole('link', { name: 'Back to Patient Directory' }));
  expect(screen.getByRole('heading', { name: 'Patient Directory' })).toBeVisible();
  expect(request).not.toHaveBeenCalled();
});

it('shows emergency recovery instead of offering a second grant after an uncertain response', async () => {
  const user = userEvent.setup();
  const refresh = vi.fn();
  render(
    <ChronicleAccessDeniedState rustV2Mode canRequestBreakGlass breakGlassUnconfirmed
      breakGlassRefreshError onBreakGlassRefresh={refresh} />,
    { wrapper: Wrapper },
  );
  expect(screen.getByText('Emergency access needs review')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Request Break-Glass Access' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Refresh record' }));
  expect(refresh).toHaveBeenCalledOnce();
});
