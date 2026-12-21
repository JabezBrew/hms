import { useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { canResumeClinicalRead } from '@/shared/hooks/useClinicalPollInterval';
import { optionalReadAccess } from '@/shared/lib/optionalReadAccess';
import { buildMyWorkScope, careAreaKeys } from '@/features/care-areas/hooks/useCareAreaQueries';
import { patchRustDashboardFreshness } from '@/features/dashboards/hooks/realtimePatchesLiveUpdates';
import { dashboardKeys } from '@/hooks/useDashboardQueries';
import { doctorDashboardKeys } from '@/hooks/useDoctorDashboard';
import { inboxKeys } from '@/hooks/useInboxQueries';
import { useRustRealtime } from './useRustRealtime';

function refreshSnapshot(client, queryKey, onlyIfMounted = false) {
  const filters = { queryKey, type: 'active', exact: true };
  const query = client.getQueryCache().find(filters);
  if (onlyIfMounted && !query) return;
  // cancelRefetch alone joins the original GET while the cache is empty.
  // Its response can predate the event, and capacity has no polling fallback.
  if (query?.state.fetchStatus === 'fetching' && query.state.data === undefined) {
    void client.cancelQueries(filters);
  }
  void client.invalidateQueries(filters, { cancelRefetch: true });
}

const pendingRefreshes = new WeakSet();

function refreshPreview(client, queryKey) {
  const filters = { queryKey, type: 'active', exact: true };
  const query = client.getQueryCache().find(filters);
  if (!query || !canResumeClinicalRead(query)) return;

  // Replace a poll that predates a hint. If another hint arrives during
  // that replacement, let the slow GET finish and run one trailing check.
  // A continuous stream must not keep aborting all visible updates.
  const pending = query.promise;
  if (query.state.isInvalidated && query.state.fetchStatus === 'fetching' && pending) {
    if (pendingRefreshes.has(pending)) return;
    pendingRefreshes.add(pending);
    void pending.then(() => {
      if (query.promise !== pending || query.state.fetchStatus !== 'idle'
        || client.getQueryCache().find(filters) !== query || !canResumeClinicalRead(query)) return;
      refreshSnapshot(client, queryKey, true);
    }, () => {}); // No automatic retry of a failed or cancelled reconciliation.
    return;
  }
  refreshSnapshot(client, queryKey, true);
}

export function useShellRealtimeRefresh({ user, facilityCode, scope, visible }) {
  const client = useQueryClient();
  const { pathname } = useLocation();
  const access = optionalReadAccess(user);
  const dashboardRoute = pathname === '/' || pathname === '/my-work' || /^\/dashboards?\//.test(pathname);
  const refresh = (queryKey) => {
    void client.invalidateQueries({ queryKey, type: 'active' }, { cancelRefetch: false });
  };

  // The Rust admin dashboard has a single summary window. Its expanded
  // capacity panel is a separate protected read with no polling timer.
  const admin = pathname === '/dashboards/admin' || (pathname === '/' && user?.role === 'admin');
  const snapshotKey = admin && scope ? [...dashboardKeys.adminV2Root({ window: 'today' }), scope]
    : pathname === '/my-work' && scope ? doctorDashboardKeys.dashboard(scope) : null;
  const refreshWork = () => refreshPreview(client, careAreaKeys.myWork(buildMyWorkScope(user, facilityCode)));
  const refreshCapacity = () => {
    if (!admin || !scope) return;
    refreshSnapshot(client, [...dashboardKeys.adminV2Capacity({ window: 'today' }), scope], true);
  };

  useRustRealtime('dashboard', visible && dashboardRoute && access.dashboardSnapshot, () => {
    if (pathname === '/my-work') {
      refreshWork();
      if (snapshotKey) refreshSnapshot(client, snapshotKey, true);
      return;
    }
    if (snapshotKey) {
      refreshSnapshot(client, snapshotKey);
      refreshCapacity();
      return;
    }
    refresh(dashboardKeys.all);
  }, undefined, snapshotKey ? delta => {
    if (!patchRustDashboardFreshness(client, snapshotKey, delta, user?.accessContext)) return false;
    if (pathname === '/my-work') refreshWork();
    else refreshCapacity();
    return true;
  } : undefined);
  useRustRealtime('notifications', visible && access.notifications, () => {
    // Reconcile every mounted list and counter once, including initial reads
    // that started before this hint. Inactive previews refresh on next open.
    for (const query of client.getQueryCache().findAll({ queryKey: inboxKeys.all })) {
      if (query.isActive()) refreshPreview(client, query.queryKey);
      else query.invalidate();
    }
  });
}
