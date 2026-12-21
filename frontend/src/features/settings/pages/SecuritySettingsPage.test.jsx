import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SecuritySettingsPage from './SecuritySettingsPage';

const mutations = vi.hoisted(() => ({ mutateAsync: vi.fn() }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ logout: vi.fn() }) }));
vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));
vi.mock('@/features/settings/hooks', () => ({
  useUserSessions: () => ({ data: [
    { id: 'current', device_label: 'Local workstation', is_current: true },
    { id: 'remote', device_label: 'Clinic tablet', is_current: false },
  ] }),
  useRevokeSession: () => mutations,
  useRevokeAllSessions: () => mutations,
  useChangePassword: () => mutations,
}));

describe('Account security', () => {
  it('distinguishes the password toggles and associates validation with the field', async () => {
    render(<SecuritySettingsPage />);
    const current = screen.getByLabelText('Current Password');
    expect(current).toHaveAttribute('autocomplete', 'current-password');
    fireEvent.click(screen.getByRole('button', { name: 'Show current password' }));
    expect(current).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('New Password')).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));
    await screen.findByText('Current password is required');
    expect(current).toHaveAccessibleDescription('Current password is required');
    expect(mutations.mutateAsync).not.toHaveBeenCalled();
  });

  it('identifies the target device before asking to sign out another session', async () => {
    render(<SecuritySettingsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out of Clinic tablet' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Clinic tablet');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(mutations.mutateAsync).not.toHaveBeenCalled();
  });
});
