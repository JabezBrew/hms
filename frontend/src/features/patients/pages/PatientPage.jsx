import { Navigate, useLocation, useParams } from 'react-router-dom';
import { useAuth } from '@/lib/auth';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { patientAliasOpensChronicle } from '@/features/patients/chronicleAccess';

/**
 * PatientPage - Role-aware compatibility redirect.
 *
 * Explicit surfaces are:
 * - /patients/:id/profile for administrative patient identity/profile work
 * - /patients/:id/chronicle for clinical Chronicle access
 *
 * @param {string} defaultAction - Optional action to trigger on mount (e.g., 'add_note')
 */
const PatientPage = ({ defaultAction }) => {
  const { id } = useParams();
  const location = useLocation();
  const { user } = useAuth();
  if (!canAccessPath(user, '/patients/:id/profile')) return <Navigate replace to="/unauthorized" />;
  const target = patientAliasOpensChronicle(user)
    ? `/patients/${id}/chronicle${location.search}`
    : `/patients/${id}/profile${location.search}`;

  return (
    <Navigate
      replace
      to={target}
      state={{ ...(location.state || {}), defaultAction }}
    />
  );
};

export default PatientPage;
