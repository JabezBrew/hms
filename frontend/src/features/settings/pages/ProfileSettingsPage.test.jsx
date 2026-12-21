import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ProfileSettingsPage from './ProfileSettingsPage';

const current = vi.hoisted(() => ({ refetch: vi.fn(), isError: false, rust: true }));
vi.mock('@/lib/api/v2/runtime', () => ({ isRustV2ApiMode: () => current.rust }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { role: 'staff' } }) }));
vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));
vi.mock('@/features/settings/hooks', () => ({
  useProfile: () => ({
    data: { first_name: 'Test', last_name: 'Staff', email: 'test@example.test' },
    refetch: current.refetch,
    isError: current.isError,
  }),
  useUpdateProfile: () => ({ isPending: false }),
}));

describe('Staff profile settings', () => {
  afterEach(() => {
    current.isError = false;
    current.rust = true;
  });

  it('only offers supported edits in the V2 profile', () => {
    render(<ProfileSettingsPage />);
    expect(screen.getByLabelText('First name')).toHaveValue('Test');
    expect(screen.getByLabelText('Last name')).toHaveValue('Staff');
    expect(screen.getByLabelText('Email address')).toHaveAttribute('readonly');
    expect(screen.queryByLabelText('Phone number')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('keeps legacy phone editing available', () => {
    current.rust = false;
    render(<ProfileSettingsPage />);
    expect(screen.getByLabelText('Phone number')).toBeEnabled();
  });

  it('offers a retry instead of a blank form when the profile could not load', () => {
    current.isError = true;
    render(<ProfileSettingsPage />);
    expect(screen.queryByLabelText('First name')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(current.refetch).toHaveBeenCalledOnce();
  });
});
