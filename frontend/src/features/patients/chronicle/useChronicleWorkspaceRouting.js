import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { captureWorkspaceReturnFocus, ownsModalContextDock } from '@/features/patients/components/workspaceDialogFocus';

import { useMultipleSlideOvers } from "@/hooks/useSlideOver";
import {
  chronicleWorkspaceIds,
  isChronicleWorkspace,
  prefetchChronicleWorkspaceResources,
} from "@/features/patients/chronicle/workspaceRegistry";
import { stripTransientChronicleParams } from "@/features/patients/chronicle/visitScopeUtils";

export function useChronicleWorkspaceRouting({
  chronicleWardPage,
  id,
  navigate,
  patientLocalId,
  pathname,
  queryClient,
  search,
}) {
  const prefetchedActionsRef = useRef(new Set());
  const rawSlideOvers = useMultipleSlideOvers(chronicleWorkspaceIds);
  const [workspaceOptions, setWorkspaceOptions] = useState(null);
  const openSlideOver = rawSlideOvers.open;
  const closeSlideOver = rawSlideOvers.close;
  const pendingReturn = useRef(null);
  useLayoutEffect(() => {
    // Restore after React has revealed the chart controls. Never move focus
    // away from a chart field the user is still editing or a new dialog.
    if (rawSlideOvers.activeSlideOver !== null || !pendingReturn.current) return;
    const restore = pendingReturn.current;
    pendingReturn.current = null;
    // The mobile chart can remain hidden for several frames after dismissal.
    // Retry only during that transition, without taking focus from a new task.
    let frame;
    const deadline = performance.now() + 250;
    const restoreIfIdle = () => {
      if (document.activeElement !== document.body || performance.now() > deadline || restore()) return;
      frame = requestAnimationFrame(restoreIfIdle);
    };
    restoreIfIdle();
    return () => cancelAnimationFrame(frame);
  }, [rawSlideOvers.activeSlideOver]);

  const focusLifetime = useRef({ mounted: false, cycle: 0 });
  useLayoutEffect(() => {
    const lifetime = focusLifetime.current; lifetime.mounted = true; lifetime.cycle++;
    return () => { lifetime.mounted = false; lifetime.cycle++; };
  }, [id, pathname]);

  useEffect(() => {
    prefetchedActionsRef.current = new Set();
  }, [id]);

  const clearQueryParams = useCallback(() => {
    const nextSearch = stripTransientChronicleParams(search);
    if (nextSearch !== search) {
      const state = Number.isSafeInteger(chronicleWardPage) && chronicleWardPage > 0
        ? { chronicleWardPage } : undefined;
      navigate({ pathname, search: nextSearch }, { replace: true, state });
    }
  }, [chronicleWardPage, navigate, pathname, search]);

  const prefetchWorkspaceForOpen = useCallback((workspaceId) => {
    prefetchChronicleWorkspaceResources(workspaceId, { patientLocalId, queryClient });
  }, [patientLocalId, queryClient]);

  const openChronicleWorkspace = useCallback((workspaceId, options = null) => {
    if (!isChronicleWorkspace(workspaceId)) return;
    const lifetime = focusLifetime.current, cycle = ++lifetime.cycle;
    const restore = captureWorkspaceReturnFocus(() => lifetime.mounted && lifetime.cycle === cycle);
    const workspaceReturnFocus = ownsModalContextDock(workspaceId) ? restore : null;
    pendingReturn.current = workspaceReturnFocus ? null : restore;
    prefetchWorkspaceForOpen(workspaceId);
    const workspaceFocusCycle = Object.freeze({});
    // A 403 invalidates network proof and can unmount the entire workspace host.
    // Only the opening that issued the read may block or retry its panel.
    const chartAccess = workspaceId === 'configuredCharts' ? {
      denied: false,
      setDenied: denied => setWorkspaceOptions(current => current?.workspaceFocusCycle === workspaceFocusCycle
        && !(current.chartAccess?.denied === 'all' && denied === true)
        ? { ...current, chartAccess: { ...current.chartAccess, denied } }
        : current),
    } : undefined;
    setWorkspaceOptions(workspaceReturnFocus || chartAccess ? { ...(options && typeof options === 'object' ? options : {}), workspaceReturnFocus, workspaceFocusCycle, chartAccess }
      : options && typeof options === 'object' ? options : null);
    openSlideOver(workspaceId);
  }, [openSlideOver, prefetchWorkspaceForOpen]);

  const closeChronicleWorkspace = useCallback(() => {
    setWorkspaceOptions(null);
    closeSlideOver();
  }, [closeSlideOver]);

  const slideOvers = useMemo(() => ({
    ...rawSlideOvers,
    close: closeChronicleWorkspace,
  }), [closeChronicleWorkspace, rawSlideOvers]);

  const prefetchActionResources = useCallback((action) => {
    if (!isChronicleWorkspace(action)) return;

    const actionToken = `${action}:${patientLocalId || 'none'}`;
    if (prefetchedActionsRef.current.has(actionToken)) {
      return;
    }
    prefetchedActionsRef.current.add(actionToken);
    prefetchChronicleWorkspaceResources(action, { patientLocalId, queryClient });
  }, [patientLocalId, queryClient]);

  return {
    clearQueryParams,
    openChronicleWorkspace,
    prefetchActionResources,
    slideOvers,
    workspaceOptions,
  };
}
