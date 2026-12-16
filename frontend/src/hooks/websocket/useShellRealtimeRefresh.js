import { useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { optionalReadAccess } from '@/shared/lib/optionalReadAccess';
import { buildMyWorkScope, careAreaKeys } from '@/features/care-areas/hooks/useCareAreaQueries';
import { patchRustDashboardFreshness } from '@/features/dashboards/hooks/realtimePatchesLiveUpdates';
import { dashboardKeys } from '@/hooks/useDashboardQueries';
import { doctorDashboardKeys } from '@/hooks/useDoctorDashboard';
import { inboxKeys } from '@/hooks/useInboxQueries';
import { referralKeys } from '@/hooks/useReferralQueries';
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

export function useShellRealtimeRefresh({ user, facilityCode, scope, visible, referralPreview }) {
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
    : pathname === '/dashboard/doctor' && scope ? doctorDashboardKeys.dashboard(scope) : null;
  const refreshCapacity = () => {
    if (!admin || !scope) return;
    refreshSnapshot(client, [...dashboardKeys.adminV2Capacity({ window: 'today' }), scope], true);
  };

  useRustRealtime('dashboard', visible && dashboardRoute && access.dashboardSnapshot, () => {
    if (snapshotKey) {
      refreshSnapshot(client, snapshotKey);
      refreshCapacity();
      return;
    }
    refresh(dashboardKeys.all);
    if (pathname === '/my-work') refresh(careAreaKeys.myWork(buildMyWorkScope(user, facilityCode)));
  }, undefined, snapshotKey ? delta => {
    if (!patchRustDashboardFreshness(client, snapshotKey, delta, user?.accessContext)) return false;
    refreshCapacity();
    return true;
  } : undefined);
  useRustRealtime('notifications', visible && access.notifications, () => {
    refresh(inboxKeys.all);
    if (referralPreview) {
      refresh([...referralKeys.notifications(), { authorizationScope: scope }]);
      refresh([...referralKeys.notificationCount(), scope]);
    }
  });
}
