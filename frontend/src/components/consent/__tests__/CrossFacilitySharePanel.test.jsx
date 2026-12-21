import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import CrossFacilitySharePanel from '../CrossFacilitySharePanel';
import ReceiveRecordPanel from '@/components/interop/ReceiveRecordPanel';
import { AuthContext } from '@/lib/auth/authContext';

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

function renderPanels() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={{ facilityCode: 'SYNTHETIC-FACILITY' }}>
        <CrossFacilitySharePanel open onClose={vi.fn()} patientIdentityId="synthetic-identity" />
        <ReceiveRecordPanel open onClose={vi.fn()} />
      </AuthContext.Provider>
    </QueryClientProvider>,
  );
}

describe('cross-facility record panels', () => {
  const originalFetch = globalThis.fetch;
  const originalRuntimeConfig = globalThis.window.__HMS_RUNTIME_CONFIG__;

  beforeEach(() => {
    globalThis.window.__HMS_RUNTIME_CONFIG__ = {
      apiMode: 'rust-v2',
      v2ApiBaseUrl: 'http://localhost:8080/api/v2',
    };
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    globalThis.window.__HMS_RUNTIME_CONFIG__ = originalRuntimeConfig;
    globalThis.fetch = originalFetch;
  });

  it('does not mount either record panel in Rust V2 even if explicitly opened', () => {
    renderPanels();
    expect(screen.queryByRole('heading', { name: 'Cross-Facility Share' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Receive Shared Record' })).not.toBeInTheDocument();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('keeps the legacy record panels available', () => {
    globalThis.window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };
    renderPanels();
    expect(screen.getByRole('heading', { name: 'Cross-Facility Share' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Receive Shared Record' })).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Cross-Facility Share' })).toHaveAttribute('data-chronicle-split');
    expect(screen.getByRole('dialog', { name: 'Receive Shared Record' })).toHaveAttribute('data-chronicle-split');
    expect(screen.getAllByText('Referral Request').length).toBeGreaterThan(0);
    expect(screen.getByText('Access Token')).toBeInTheDocument();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
