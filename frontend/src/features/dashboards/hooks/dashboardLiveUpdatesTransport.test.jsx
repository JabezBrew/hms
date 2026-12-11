import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useDoctorDashboardLiveUpdates } from './useDoctorDashboardLiveUpdates';
import { useInpatientDashboardLiveUpdates } from './useInpatientDashboardLiveUpdates';
import { useReceptionDashboardLiveUpdates } from './useReceptionDashboardLiveUpdates';

const auth = vi.hoisted(() => ({
  isAuthenticated: true,
  facilityCode: 'TEST',
  user: { role: 'doctor' },
  getAccessToken: vi.fn(),
  refreshAccessToken: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ useAuth: () => auth }));

class MockWebSocket {
  static OPEN = 1;
  static connections = [];

  constructor(url, protocols) {
    this.url = url;
    this.protocols = protocols;
    this.close = vi.fn();
    MockWebSocket.connections.push(this);
  }
}

const streams = [
  ['my work', 'doctor', useDoctorDashboardLiveUpdates, { stream: 'my-work' }, '/ws/dashboards/my-work/'],
  ['clinic', 'doctor', useDoctorDashboardLiveUpdates, { stream: 'clinic' }, '/ws/dashboards/clinic/'],
  ['inpatient', 'doctor', useInpatientDashboardLiveUpdates, {}, '/ws/dashboards/inpatient/'],
  ['reception', 'receptionist', useReceptionDashboardLiveUpdates, {}, '/ws/dashboards/reception/'],
];

function createWrapper() {
  const queryClient = new QueryClient();
  return function Wrapper({ children }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe.each(streams)('%s dashboard transport', (_name, role, useLiveUpdates, options, path) => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user = { role };
    auth.getAccessToken.mockReturnValue('synthetic-token');
    MockWebSocket.connections = [];
    vi.stubGlobal('WebSocket', MockWebSocket);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('keeps polling eligible in Rust mode without requesting a legacy socket token', () => {
    vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
    const { result } = renderHook(() => useLiveUpdates(options), { wrapper: createWrapper() });

    expect(MockWebSocket.connections).toHaveLength(0);
    expect(auth.getAccessToken).not.toHaveBeenCalled();
    expect(auth.refreshAccessToken).not.toHaveBeenCalled();
    expect(result.current.isConnected).toBe(false);
  });

  it('connects on the existing legacy path and disconnects when Rust mode takes over', () => {
    vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'legacy' });
    const { result, rerender } = renderHook(() => useLiveUpdates(options), { wrapper: createWrapper() });

    expect(MockWebSocket.connections).toHaveLength(1);
    const [socket] = MockWebSocket.connections;
    expect(new URL(socket.url).pathname).toBe(path);
    expect(socket.protocols).toEqual(['hms.jwt', 'synthetic-token']);
    act(() => socket.onopen());
    expect(result.current.isConnected).toBe(true);

    vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
    rerender();
    expect(socket.close).toHaveBeenCalledOnce();
    expect(result.current.isConnected).toBe(false);
    expect(MockWebSocket.connections).toHaveLength(1);
  });
});
