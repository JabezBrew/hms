import { useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { optionalReadAccess } from '@/shared/lib/optionalReadAccess';
import { buildMyWorkScope, careAreaKeys } from '@/features/care-areas/hooks/useCareAreaQueries';
import { dashboardKeys } from '@/hooks/useDashboardQueries';
import { doctorDashboardKeys } from '@/hooks/useDoctorDashboard';
import { inboxKeys } from '@/hooks/useInboxQueries';
import { referralKeys } from '@/hooks/useReferralQueries';
import { useRustRealtime } from './useRustRealtime';

export function useShellRealtimeRefresh({ user, facilityCode, scope, visible, referralPreview }) {
  const client = useQueryClient();
  const { pathname } = useLocation();
  const access = optionalReadAccess(user);
  const dashboardRoute = pathname === '/' || pathname === '/my-work' || /^\/dashboards?\//.test(pathname);
  const refresh = (queryKey) => {
    void client.invalidateQueries({ queryKey, type: 'active' }, { cancelRefetch: false });
  };

  useRustRealtime('dashboard', visible && dashboardRoute && access.dashboardSnapshot, () => {
    refresh(dashboardKeys.all);
    if (pathname === '/dashboard/doctor') refresh(doctorDashboardKeys.dashboard());
    if (pathname === '/my-work') refresh(careAreaKeys.myWork(buildMyWorkScope(user, facilityCode)));
  });
  useRustRealtime('notifications', visible && access.notifications, () => {
    refresh(inboxKeys.all);
    if (referralPreview) {
      refresh([...referralKeys.notifications(), { authorizationScope: scope }]);
      refresh([...referralKeys.notificationCount(), scope]);
    }
  });
}
