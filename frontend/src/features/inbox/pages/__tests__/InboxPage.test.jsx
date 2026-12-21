import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import InboxPage from '../InboxPage';

const inbox = vi.hoisted(() => ({ read: vi.fn(), items: vi.fn(), counts: vi.fn() }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: {} }) }));
vi.mock('@/features/auth/useAuthScope', () => ({ useAuthScope: () => 'current-scope' }));
vi.mock('@/features/admissions/advisory/AdmissionAdvisoryInbox', () => ({ default: () => null }));
vi.mock('@/features/inbox/hooks', () => ({
  inboxKeys: { list: params => ['inbox', 'list', params], counts: () => ['inbox', 'counts'] },
  useInboxItems: inbox.items,
  useInboxCounts: inbox.counts,
  useMarkInboxRead: () => ({ mutate: inbox.read }),
}));

const notification = {
  id: 'synthetic',
  title: 'Foundation notification',
  summary: 'The complete message should be visible here.',
  occurred_at: '2026-01-01T00:00:00Z',
};

function showInbox() {
  render(
    <MemoryRouter initialEntries={['/inbox']}>
      <Routes>
        <Route path="/inbox" element={<InboxPage />} />
        <Route path="/referrals/inbox" element={<div>Referral destination</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('Inbox notification actions', () => {
  beforeEach(() => {
    inbox.counts.mockReturnValue({ data: { total: 1 } });
  });

  it('shows a full informational message with an independent mark-read action', () => {
    inbox.items.mockReturnValue({ data: { results: [{ ...notification, action_url: null }] } });
    showInbox();
    expect(inbox.items).toHaveBeenCalledWith({}, { queryKey: ['inbox', 'list', {}, 'current-scope'] });
    expect(screen.getByText(notification.summary)).not.toHaveClass('truncate');
    expect(screen.queryByText('Open')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mark read' }));
    expect(inbox.read).toHaveBeenCalledWith(notification.id);
  });

  it('marks the active filter without double-counting an unread action', () => {
    inbox.items.mockReturnValue({ data: { results: [{ ...notification, is_action_required: true }] } });
    inbox.counts.mockReturnValue({ data: { total: 1, unread: 1, action_required: 1 } });
    showInbox();
    const all = screen.getByRole('button', { name: 'All 1', pressed: true });
    fireEvent.click(screen.getByRole('button', { name: 'Action Required 1' }));
    expect(all).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Action Required 1', pressed: true })).toBeVisible();
    expect(screen.getByRole('article')).toHaveTextContent(notification.summary);
  });

  it('only opens explicit internal destinations', () => {
    const results = ['/referrals/inbox', '//invalid.example', '/\\invalid.example', 'https://invalid.example']
      .map((action_url, id) => ({ ...notification, id, action_url }));
    inbox.items.mockReturnValue({ data: { results } });
    showInbox();
    fireEvent.click(screen.getByRole('link', { name: 'Open' }));
    expect(screen.getByText('Referral destination')).toBeInTheDocument();
    expect(inbox.read).not.toHaveBeenCalled();
  });

  it('does not present failed or denied reads as an empty or stale inbox', () => {
    inbox.items.mockReturnValue({ isError: true, data: { results: [notification] } });
    showInbox();
    expect(screen.getByText('Inbox unavailable')).toBeInTheDocument();
    expect(screen.queryByText(notification.summary)).toBeNull();
  });
});
