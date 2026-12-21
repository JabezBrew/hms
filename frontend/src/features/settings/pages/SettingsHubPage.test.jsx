import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SettingsHubPage from './SettingsHubPage';

const state = vi.hoisted(() => ({ user: { role: 'doctor' }, features: { clinical_notes: true }, navigate: vi.fn() }));
const runtime = window.__HMS_RUNTIME_CONFIG__;
vi.mock('react-router-dom', () => ({ useNavigate: () => state.navigate }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock('@/hooks/useSystemQueries', () => ({ useSystemCapabilities: () => ({ data: { features: state.features } }) }));
vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));

describe('Settings workflow links', () => {
  afterEach(() => { window.__HMS_RUNTIME_CONFIG__ = runtime; });
  beforeEach(() => {
    state.user = { role: 'doctor' };
    state.features = { clinical_notes: true };
    state.navigate.mockClear();
  });

  it('opens the supported clinical template manager instead of a placeholder', () => {
    render(<SettingsHubPage />);
    fireEvent.click(screen.getByRole('button', { name: /^Clinical Templates:/ }));
    expect(state.navigate).toHaveBeenCalledWith('/clinical-notes/templates');
    expect(screen.queryByText('Coming Soon')).not.toBeInTheDocument();
  });

  it('hides clinical templates when the facility feature is unavailable', () => {
    state.features = {};
    render(<SettingsHubPage />);
    expect(screen.queryByRole('button', { name: /^Clinical Templates:/ })).not.toBeInTheDocument();
  });

  it('matches the destination route role restrictions', () => {
    state.user = { role: 'pharmacist' };
    render(<SettingsHubPage />);
    expect(screen.queryByRole('button', { name: /^Clinical Templates:/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Preferences:/ })).toBeVisible();
  });

  it('opens the Rust catalog with current clinical grants and no deployment metadata', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    state.features = undefined;
    state.user = {
      id: 'staff-1',
      role: 'staff',
      adminAccess: { capabilities: ['clinical_documentation.view', 'patient.demographics.view'] },
      accessContext: { facility_id: 'facility-1', active_profile: 'hospital', features: ['encounters'], patient_visibility: ['demographics'] },
    };
    render(<SettingsHubPage />);
    fireEvent.click(screen.getByRole('button', { name: /^Clinical Templates:/ }));
    expect(state.navigate).toHaveBeenCalledWith('/clinical-notes/templates');
  });

  it('hides the Rust catalog when the user lacks its clinical read grant', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    state.user = { role: 'doctor' };
    render(<SettingsHubPage />);
    expect(screen.queryByRole('button', { name: /^Clinical Templates:/ })).not.toBeInTheDocument();
  });
  it('opens network access only for the real Rust capability', () => { window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }; state.user = { role: 'admin', adminAccess: { capabilities: ['admin.authority.manage'] } }; render(<SettingsHubPage />); fireEvent.click(screen.getByRole('button', { name: /^Network Access:/ })); expect(state.navigate).toHaveBeenCalledWith('/settings/network-access'); });
  it('does not advertise network configuration from an admin role alone', () => { window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }; state.user = { role: 'admin' }; render(<SettingsHubPage />); expect(screen.queryByRole('button', { name: /^Network Access:/ })).not.toBeInTheDocument(); });

  it('offers Facility services only to authorized V2 managers', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    state.features = { admin: true };
    state.user = { role: 'admin' };
    const { rerender } = render(<SettingsHubPage />);
    expect(screen.queryByRole('button', { name: /^Facility services:/ })).toBeNull();
    state.user = { adminAccess: { capabilities: ['admin.feature_entitlements.manage'] } };
    rerender(<SettingsHubPage />);
    expect(screen.queryByRole('button', { name: /^Facility services:/ })).toBeNull();
    state.user = { ...state.user, accessContext: { facility_id: 'facility-1', features: ['admin'] } };
    rerender(<SettingsHubPage />);
    fireEvent.click(screen.getByRole('button', { name: /^Facility services:/ }));
    expect(state.navigate).toHaveBeenCalledWith('/settings/feature-entitlements');
    expect(screen.queryByRole('button', { name: /^Patient chart access:/ })).toBeNull();
    state.user.adminAccess.capabilities.push('admin.authority.manage');
    rerender(<SettingsHubPage />);
    fireEvent.click(screen.getByRole('button', { name: /^Patient chart access:/ }));
    expect(state.navigate).toHaveBeenCalledWith('/settings/feature-entitlements#chart-access');
  });
});
