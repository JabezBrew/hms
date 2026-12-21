import { useCallback, useEffect } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useTableNavigation } from '@/shared/hooks/useRouteTableState';

// Keep private filters out of the address bar. Changing a filter and resetting
// the page must be a single navigation so that neither update clobbers the other.
export function useBillingListParams(stateKey, { includePatient = false } = {}) {
  const { pathname, hash } = useLocation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [filters, tableNavigation] = useTableNavigation(stateKey, {
    search: params.get('search') || '',
    ...(includePatient ? { patientId: params.get('patient') || '' } : {}),
  });

  const update = useCallback((updater, { filters: patch, replace = Boolean(patch) } = {}) => {
    const next = typeof updater === 'function' ? updater(params) : new URLSearchParams(updater);
    next.delete('search');
    next.delete('patient');
    navigate({ pathname, search: next.toString(), hash }, { ...tableNavigation(patch), replace });
  }, [hash, navigate, params, pathname, tableNavigation]);

  useEffect(() => {
    if (params.has('search') || params.has('patient')) update(params, { replace: true });
  }, [params, update]);

  return [params, update, filters];
}
