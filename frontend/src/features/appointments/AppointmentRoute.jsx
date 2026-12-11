import { Navigate } from 'react-router-dom';
import { useAuth } from '@/lib/auth';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { canManageAppointments, canReadAppointments } from './access';

export default function AppointmentRoute({ page: Page, requiresManage }) {
  const { user } = useAuth();
  if (isRustV2ApiMode()) {
    const hasAccess = requiresManage ? canManageAppointments(user) : canReadAppointments(user);
    if (!hasAccess) return <Navigate to="/unauthorized" replace />;
  }
  return <Page />;
}
