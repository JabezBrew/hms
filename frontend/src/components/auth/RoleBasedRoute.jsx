import { Navigate } from 'react-router-dom';
import { useAuth } from '@/lib/auth';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { userCanAccess } from '@/shared/lib/access';

/**
 * A component that restricts access to routes based on user roles.
 * 
 * @param {Object} props - Component props
 * @param {React.ReactNode} props.children - The route content to render if authorized
 * @param {string[]} props.allowedRoles - Array of roles that are allowed to access this route
 * @param {string[]} props.allowedCapabilities - Array of admin capabilities that are allowed to access this route
 * @param {string} [props.redirectTo='/unauthorized'] - Where to redirect if not authorized
 * @returns {React.ReactNode} The route content or a redirect
 */
export function RoleBasedRoute({ children, routePath, allowedRoles, allowedCapabilities, redirectTo = '/unauthorized' }) {
  const { user, isAuthenticated } = useAuth();
  
  // If not authenticated, redirect to login
  if (!isAuthenticated) {
    return <Navigate to="/login" />;
  }
  
  const admitted = routePath && isRustV2ApiMode()
    ? canAccessPath(user, routePath)
    : userCanAccess(user, { roles: allowedRoles, capabilities: allowedCapabilities });
  if (admitted) {
    return children;
  }
  
  // Otherwise redirect to unauthorized page
  return <Navigate to={redirectTo} />;
}
