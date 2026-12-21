import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import ReferralForm from '@/components/referrals/ReferralForm';
import ChronicleCopilotSlideOver from '../ChronicleCopilotSlideOver';

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: {} }) }));
vi.mock('@/features/referrals/hooks', () => ({
  useCreateReferral: () => ({}),
  useSubmitReferral: () => ({}),
}));

it.each([
  ['Request Consult', ReferralForm, /Reason for Referral/],
  ['Ask Chronicle', ChronicleCopilotSlideOver, /Question about this patient/],
])('preserves work in %s while chart focus changes', async (title, Panel, field) => {
  const events = userEvent.setup();
  const close = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <button type="button">Read prior note</button>
      <Panel open patient={{ id: 'synthetic' }} onClose={close} />
    </QueryClientProvider>
  );
  const panel = screen.getByRole('dialog', { name: title });
  expect(panel).toHaveAttribute('data-chronicle-split');
  expect(panel).not.toHaveAttribute('aria-modal');
  const input = screen.getByRole('textbox', { name: field });
  await events.type(input, 'Draft');
  await events.click(screen.getByRole('button', { name: 'Read prior note' }));
  await events.keyboard('{Escape}');
  expect(close).not.toHaveBeenCalled();
  expect(input).toHaveValue('Draft');
  await events.click(input);
  await events.keyboard('{Escape}');
  expect(close).toHaveBeenCalledTimes(1);
});
