import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

// Return router options for callers that already own a search-parameter change.
// Only enum/page values belong in the URL, not the table's private filters.
export function useTableNavigation(stateKey, initialState) {
  const location = useLocation();
  const locationStateRef = useRef(location.state || {});
  const [state, setState] = useState(() => ({
    ...initialState,
    ...(location.state?.[stateKey] || {}),
  }));
  const stateRef = useRef(state);

  useEffect(() => {
    locationStateRef.current = location.state || {};
  }, [location.state]);

  const updateTableState = useCallback((updater) => {
    const previous = stateRef.current;
    const next = typeof updater === 'function' ? updater(previous) : { ...previous, ...updater };
    stateRef.current = next;
    setState(next);
    locationStateRef.current = { ...locationStateRef.current, [stateKey]: next };
    return { state: locationStateRef.current, preventScrollReset: true };
  }, [stateKey]);

  return [state, updateTableState];
}

export function useRouteTableState(stateKey, initialState) {
  const location = useLocation();
  const navigate = useNavigate();
  const [state, updateTableState] = useTableNavigation(stateKey, initialState);
  const setRouteTableState = useCallback((updater) => {
    navigate(`${location.pathname}${location.search}${location.hash}`, {
      ...updateTableState(updater),
      replace: true,
    });
  }, [location.pathname, location.search, location.hash, navigate, updateTableState]);

  // Defer the update until the tab has been validated. A separate navigation
  // for the table would reapply the old search string over the selected tab.
  const tableNavigation = useCallback((updater) => () => updateTableState(updater), [updateTableState]);

  return [state, setRouteTableState, tableNavigation];
}
