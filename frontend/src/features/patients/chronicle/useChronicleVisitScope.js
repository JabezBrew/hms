import { useCallback, useMemo } from "react";

import {
  buildChronicleSearch,
  CHRONICLE_ALL_VISITS,
  CHRONICLE_VISIT_PARAM,
  resolveChronicleVisitScope,
} from "@/features/patients/chronicle/visitScopeUtils";

export function useChronicleVisitScope({
  activeEncounter,
  activeEncounterId,
  areEncountersLoading,
  canFetchClinical,
  encounters,
  formatEncounterScopeLabel,
  navigate,
  navigationState,
  pathname,
  search,
  visitParam,
}) {
  const resolvedVisitScope = useMemo(() => resolveChronicleVisitScope({
    requestedVisit: visitParam,
    activeEncounterId: activeEncounter?.id || activeEncounterId,
    encounters,
    areEncountersLoading,
  }), [
    activeEncounter?.id,
    activeEncounterId,
    areEncountersLoading,
    encounters,
    visitParam,
  ]);

  const isAllVisitsScope = resolvedVisitScope === CHRONICLE_ALL_VISITS;
  const selectedEncounterId = !resolvedVisitScope || isAllVisitsScope ? null : resolvedVisitScope;
  const isVisitScopePending = canFetchClinical && !resolvedVisitScope;
  const selectedEncounter = useMemo(
    () => encounters?.find((encounter) => String(encounter.id) === String(selectedEncounterId)) || null,
    [encounters, selectedEncounterId],
  );
  const chartContextEncounter = useMemo(() => {
    if (isAllVisitsScope) {
      return null;
    }
    return selectedEncounter || (selectedEncounterId && String(activeEncounter?.id) === String(selectedEncounterId) ? activeEncounter : null);
  }, [activeEncounter, isAllVisitsScope, selectedEncounter, selectedEncounterId]);
  const chartContextAdmissionId = !isAllVisitsScope && !isVisitScopePending && (chartContextEncounter?.admission_id
    || chartContextEncounter?.admission?.id
    || null) || null;

  const visitScopeOptions = useMemo(() => {
    const options = [{
      value: CHRONICLE_ALL_VISITS,
      label: 'All history',
    }];

    if (!Array.isArray(encounters)) {
      return options;
    }

    return options.concat(
      encounters.map((encounter) => ({
        value: String(encounter.id),
        label: formatEncounterScopeLabel(encounter, activeEncounter?.id),
      })),
    );
  }, [activeEncounter?.id, encounters, formatEncounterScopeLabel]);

  const visitScopeRedirectSearch = useMemo(() => {
    if (areEncountersLoading || !canFetchClinical || !visitParam || !resolvedVisitScope || visitParam === resolvedVisitScope) {
      return null;
    }

    return buildChronicleSearch(search, {
      updates: {
        [CHRONICLE_VISIT_PARAM]: resolvedVisitScope,
      },
    });
  }, [areEncountersLoading, canFetchClinical, resolvedVisitScope, search, visitParam]);

  const handleVisitScopeChange = useCallback((nextVisitScope) => {
    const nextSearch = buildChronicleSearch(search, {
      updates: {
        [CHRONICLE_VISIT_PARAM]: nextVisitScope,
      },
    });

    const chronicleWardPage = navigationState?.chronicleWardPage;
    const state = Number.isSafeInteger(chronicleWardPage) && chronicleWardPage > 0
      ? { chronicleWardPage } : undefined;
    navigate({ pathname, search: nextSearch }, { replace: true, state });
  }, [navigate, navigationState, pathname, search]);

  const handleViewAllHistory = useCallback(() => {
    handleVisitScopeChange(CHRONICLE_ALL_VISITS);
  }, [handleVisitScopeChange]);

  const handleViewCurrentVisit = useCallback(() => {
    if (!activeEncounter?.id) {
      return;
    }

    handleVisitScopeChange(String(activeEncounter.id));
  }, [activeEncounter?.id, handleVisitScopeChange]);

  const chronicleVisitState = useMemo(() => ({
    isAllVisitsScope,
    resolvedVisitScope,
    selectedEncounterId,
  }), [isAllVisitsScope, resolvedVisitScope, selectedEncounterId]);

  return {
    chartContextAdmissionId,
    chartContextEncounter,
    chronicleVisitState,
    handleViewAllHistory,
    handleViewCurrentVisit,
    handleVisitScopeChange,
    isAllVisitsScope,
    isVisitScopePending,
    resolvedVisitScope,
    selectedEncounter,
    selectedEncounterId,
    visitScopeRedirectSearch,
    visitScopeOptions,
  };
}
