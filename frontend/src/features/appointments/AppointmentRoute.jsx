import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/lib/auth';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { canManageAppointments, canReadAppointments, schedulingPaths } from './access';

export default function AppointmentRoute({ page: Page, requiresManage }) {
  const { user } = useAuth();
  if (isRustV2ApiMode()) {
    const hasAccess = requiresManage ? canManageAppointments(user) : canReadAppointments(user);
    if (!hasAccess) return <Navigate to="/unauthorized" replace />;
  }
  return <Page />;
}

export function AppointmentCreateRedirect() {
  const { search, state } = useLocation();
  return <Navigate replace to={{ pathname: schedulingPaths.create, search }} state={state} />;
}
