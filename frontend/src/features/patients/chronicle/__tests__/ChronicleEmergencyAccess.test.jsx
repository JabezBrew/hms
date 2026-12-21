import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { ChronicleEmergencyAccess } from '../ChronicleEmergencyAccess';

it('reserves no space when there is no emergency grant', () => {
  const { container } = render(<ChronicleEmergencyAccess onEnd={vi.fn()} />);
  expect(container).toBeEmptyDOMElement();
});

it('keeps the expiry and end action visible for an active grant', async () => {
  const end = vi.fn();
  const expiresAt = '2026-12-21T10:30:00Z';
  render(<ChronicleEmergencyAccess expiresAt={expiresAt} onEnd={end} />);
  expect(screen.getByRole('status').querySelector('time')).toHaveAttribute('datetime', expiresAt);
  await userEvent.click(screen.getByRole('button', { name: 'End my emergency access' }));
  expect(end).toHaveBeenCalledOnce();
});

it('keeps recovery actions available when grant status is unknown', () => {
  render(<ChronicleEmergencyAccess statusError />);
  expect(screen.getByText(/status could not be checked/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Refresh record' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'End my emergency access' })).toBeEnabled();
});
