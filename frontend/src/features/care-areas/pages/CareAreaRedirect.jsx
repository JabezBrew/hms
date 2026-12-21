import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/lib/auth';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { ROLES } from '@/shared/constants/roles';

export default function CareAreaRedirect({ area }) {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const clinical = canAccessPath(user, '/my-work');
  const reception = area === 'outpatient' && (!clinical || user?.role === ROLES.RECEPTIONIST)
    && canAccessPath(user, '/dashboards/reception');
  if (!clinical && !reception) {
    const fallback = { inpatient: '/ward-board', emergency: '/triage', outpatient: '/appointments' }[area];
    return <Navigate replace to={canAccessPath(user, fallback) ? fallback : '/unauthorized'} />;
  }
  const target = reception ? '/dashboards/reception' : '/my-work';
  const search = new URLSearchParams({ tab: reception ? 'waiting-room' : area });
  const clinic = params.get('clinic');
  if (area === 'outpatient' && clinic && /^[\w-]+$/.test(clinic)) search.set('clinic', clinic);
  return <Navigate replace to={target + '?' + search} />;
}
