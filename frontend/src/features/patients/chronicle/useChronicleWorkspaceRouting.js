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
    const workspaceReturnFocus = ownsModalContextDock(workspaceId)
      ? captureWorkspaceReturnFocus(() => lifetime.mounted && lifetime.cycle === cycle) : null;
    prefetchWorkspaceForOpen(workspaceId);
    setWorkspaceOptions(workspaceReturnFocus ? { ...(options && typeof options === 'object' ? options : {}), workspaceReturnFocus, workspaceFocusCycle: Object.freeze({}) }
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
