import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { StrictMode } from 'react';

vi.mock('sonner', () => {
  const fn = vi.fn();
  fn.warning = vi.fn();
  fn.info = vi.fn();
  return { toast: fn };
});

vi.mock('@/lib/auth', () => ({
  useAuth: vi.fn(),
}));

vi.mock('@/shared/lib/workspaceAccess', () => ({ canAccessPath: vi.fn() }));

vi.mock('@/features/inbox/hooks', () => ({
  useInboxItems: vi.fn(),
  useInboxCounts: vi.fn(() => ({})),
  unreadPreviewParams: { status: 'unread', page_size: 20 },
  useMarkInboxRead: vi.fn(),
  inboxKeys: { counts: () => ['inbox', 'counts'], list: params => ['inbox', 'list', params] },
}));

import { toast } from 'sonner';
import { useAuth } from '@/lib/auth';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { useInboxItems, useMarkInboxRead } from '@/features/inbox/hooks';
import LoginInboxToaster from '../LoginInboxToaster';

const renderToaster = () =>
  render(
    <MemoryRouter>
      <LoginInboxToaster />
    </MemoryRouter>,
  );

const item = (overrides = {}) => ({
  id: overrides.id || crypto.randomUUID(),
  source_type: 'lab_result',
  source_id: crypto.randomUUID(),
  title: 'Lab Results Ready',
  summary: 'CBC completed for Jane Doe',
  action_url: '/patients/123?action=view_lab_results',
  priority: 'normal',
  status: 'unread',
  is_action_required: true,
  is_read: false,
  occurred_at: '2026-05-04T10:00:00Z',
  ...overrides,
});

describe('LoginInboxToaster', () => {
  let mutate;

  beforeEach(() => {
    sessionStorage.clear();
    vi.clearAllMocks();
    useAuth.mockReturnValue({ isAuthenticated: true });
    mutate = vi.fn();
    useMarkInboxRead.mockReturnValue({ mutate });
  });

  it('does nothing when pending-login flag is not set', () => {
    useInboxItems.mockReturnValue({ data: { results: [item()], count: 1 } });

    renderToaster();

    expect(toast).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
  });

  it.each([false, true])('requires inbox access before reading alerts and protects notification titles (admitted %s)', admitted => {
    const runtime = window.__HMS_RUNTIME_CONFIG__;
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    try {
      sessionStorage.setItem('hms.pendingLoginToast', '1');
      const user = { adminAccess: { capabilities: ['notification.view'] }, accessContext: { features: ['dashboards'] } };
      useAuth.mockReturnValue({ isAuthenticated: true, user });
      canAccessPath.mockReturnValue(admitted);
      useInboxItems.mockReturnValue({ data: { results: [item({ title: 'Private notification', priority: 'urgent' })], count: 1 } });
      renderToaster();
      expect(canAccessPath).toHaveBeenCalledWith(user, '/inbox');
      expect(useInboxItems.mock.lastCall[1].enabled).toBe(admitted);
      expect(toast.warning).toHaveBeenCalledTimes(admitted ? 1 : 0);
      expect(toast).toHaveBeenCalledTimes(admitted ? 1 : 0);
      if (admitted) {
        expect(toast.warning.mock.calls[0][0]).toBe('Urgent inbox item');
        expect(toast.warning.mock.calls[0][1].description).toBeUndefined();
        expect(toast.mock.calls[0][1].action.label).toBe('Open Inbox');
      }
    } finally {
      window.__HMS_RUNTIME_CONFIG__ = runtime;
    }
  });

  it('does nothing when there are no unread items', () => {
    sessionStorage.setItem('hms.pendingLoginToast', '1');
    useInboxItems.mockReturnValue({ data: { results: [], count: 0 } });

    renderToaster();

    expect(toast).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('fires a single summary toast when no urgent items', () => {
    sessionStorage.setItem('hms.pendingLoginToast', '1');
    useInboxItems.mockReturnValue({
      data: {
        results: [
          item({ title: 'Routine 1', priority: 'routine' }),
          item({ title: 'Normal 1', priority: 'normal' }),
        ],
        count: 9,
      },
    });

    renderToaster();

    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0]).toBe('9 unread');
  });

  it('fires up to 3 urgent toasts + summary, newest first', () => {
    sessionStorage.setItem('hms.pendingLoginToast', '1');
    useInboxItems.mockReturnValue({
      data: {
        results: [
          item({ title: 'U Old', priority: 'urgent', occurred_at: '2026-05-04T01:00:00Z' }),
          item({ title: 'U Mid', priority: 'urgent', occurred_at: '2026-05-04T05:00:00Z' }),
          item({ title: 'U New', priority: 'emergency', occurred_at: '2026-05-04T09:00:00Z' }),
          item({ title: 'U Extra', priority: 'urgent', occurred_at: '2026-05-04T02:00:00Z' }),
          item({ title: 'Routine', priority: 'routine' }),
        ],
        count: 12,
      },
    });

    renderToaster();

    expect(toast.warning).toHaveBeenCalledTimes(3);
    expect(toast.warning.mock.calls[0][0]).toBe('U New');
    expect(toast.warning.mock.calls[1][0]).toBe('U Mid');
    expect(toast.warning.mock.calls[2][0]).toBe('U Extra');

    // Summary fires once
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0]).toBe('12 unread • 4 urgent');
  });

  it('omits PHI summary from urgent toasts (title only, no description)', () => {
    sessionStorage.setItem('hms.pendingLoginToast', '1');
    useInboxItems.mockReturnValue({
      data: {
        results: [
          item({ title: 'CRITICAL Lab', priority: 'urgent', summary: 'Potassium for John Smith' }),
        ],
        count: 1,
      },
    });

    renderToaster();

    const opts = toast.warning.mock.calls[0][1];
    expect(opts.description).toBeUndefined();
  });

  it('View click calls markRead then navigates', () => {
    sessionStorage.setItem('hms.pendingLoginToast', '1');
    const u = item({ id: 'abc', title: 'Urgent', priority: 'urgent', action_url: '/patients/x' });
    useInboxItems.mockReturnValue({ data: { results: [u], count: 1 } });

    renderToaster();

    const opts = toast.warning.mock.calls[0][1];
    act(() => {
      opts.action.onClick();
    });

    expect(mutate).toHaveBeenCalledWith('abc');
  });

  it('consumes the flag so a remount does not retoast', () => {
    sessionStorage.setItem('hms.pendingLoginToast', '1');
    useInboxItems.mockReturnValue({ data: { results: [item()], count: 3 } });

    const { unmount } = renderToaster();
    expect(toast).toHaveBeenCalledTimes(1);

    unmount();
    renderToaster();

    expect(toast).toHaveBeenCalledTimes(1);
  });

  it('skips when unauthenticated', () => {
    sessionStorage.setItem('hms.pendingLoginToast', '1');
    useAuth.mockReturnValue({ isAuthenticated: false });
    useInboxItems.mockReturnValue({ data: undefined });

    renderToaster();

    expect(toast).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
  });
});


describe('LoginInboxToaster React StrictMode commit behavior', () => {
  beforeEach(() => {
    sessionStorage.clear(); vi.clearAllMocks();
    useAuth.mockReturnValue({ isAuthenticated: true });
    useMarkInboxRead.mockReturnValue({ mutate: vi.fn() });
  });
  const strictTree = () => <StrictMode><MemoryRouter><LoginInboxToaster /></MemoryRouter></StrictMode>;

  it('consumes one pending flag and preserves exactly one summary through replay and remount', () => {
    sessionStorage.setItem('hms.pendingLoginToast', '1');
    const remove = vi.spyOn(sessionStorage, 'removeItem');
    useInboxItems.mockReturnValue({ data: { results: [item({ title: 'Synthetic routine update' })], count: 7 } });
    const view = render(strictTree());

    expect(remove.mock.calls.filter(([key]) => key === 'hms.pendingLoginToast')).toHaveLength(1);
    expect(sessionStorage.getItem('hms.pendingLoginToast')).toBeNull();
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0]).toBe('7 unread');
    view.rerender(strictTree());
    expect(toast).toHaveBeenCalledTimes(1);
    view.unmount(); render(strictTree());
    expect(toast).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls.filter(([key]) => key === 'hms.pendingLoginToast')).toHaveLength(1);
  });

  it('keeps the committed login armed until asynchronous unread data arrives without duplicate urgent toasts', () => {
    sessionStorage.setItem('hms.pendingLoginToast', '1');
    const remove = vi.spyOn(sessionStorage, 'removeItem');
    useInboxItems.mockReturnValue({ data: undefined });
    const view = render(strictTree());
    expect(toast).not.toHaveBeenCalled();
    expect(useInboxItems.mock.calls.some(([, options]) => options.enabled === true)).toBe(true);
    useInboxItems.mockReturnValue({ data: { results: [item({ title: 'Synthetic urgent update', priority: 'urgent' })], count: 1 } });
    view.rerender(strictTree()); view.rerender(strictTree());
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0]).toBe('1 unread • 1 urgent');
    expect(remove.mock.calls.filter(([key]) => key === 'hms.pendingLoginToast')).toHaveLength(1);
  });
});
