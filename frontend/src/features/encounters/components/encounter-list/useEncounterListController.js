import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuth } from '@/lib/auth';
import { canUseEmergencyEncounters } from '@/shared/lib/features';
import { useDashboardModuleGates } from '@/features/dashboards/hooks';
import { useEncounters } from '@/features/encounters/hooks/useEncounterQueries';
import { useRouteTableState } from '@/shared/hooks/useRouteTableState';
import { useUrlEnumParam } from '@/shared/hooks/useUrlEnumParam';
import {
  ENCOUNTER_PAGE_SIZE,
  INITIAL_ENCOUNTER_FILTERS,
  ENCOUNTER_TABS,
  ENCOUNTER_TYPE_OPTIONS,
  RUST_V2_ENCOUNTER_TABS,
  RUST_V2_ENCOUNTER_STATUS_OPTIONS,
  RUST_V2_ENCOUNTER_TYPE_OPTIONS,
} from './encounterListConstants';
import {
  buildEncounterQueryParams,
  filterEncounterTabsForFeatures,
  filterEncounterTypeOptionsForFeatures,
  hasActiveEncounterFilters,
} from './encounterListUtils';

const ENCOUNTER_TAB_RESET_PARAMS = Object.freeze(['page']);

export function useEncounterListController() {
  const navigate = useNavigate();
  const rustV2Mode = isRustV2ApiMode();
  const moduleGate = useDashboardModuleGates();
  const { user } = useAuth();
  const emergency = moduleGate.emergencyEncountersEnabled && canUseEmergencyEncounters(user, 'encounter.view');
  const [persistedEncounterState, setPersistedEncounterState] = useRouteTableState('encounters:listTable', {
    currentPage: 1,
    filters: INITIAL_ENCOUNTER_FILTERS,
  });
  const featureGates = useMemo(() => ({
    emergency,
    inpatient: moduleGate.inpatientAdmissionsEnabled,
    outpatient: moduleGate.outpatientEncountersEnabled,
    triage: emergency,
  }), [
    emergency,
    moduleGate.inpatientAdmissionsEnabled,
    moduleGate.outpatientEncountersEnabled,
  ]);
  const baseTabs = rustV2Mode ? RUST_V2_ENCOUNTER_TABS : ENCOUNTER_TABS;
  const baseTypeOptions = rustV2Mode ? RUST_V2_ENCOUNTER_TYPE_OPTIONS : ENCOUNTER_TYPE_OPTIONS;
  const visibleTabs = useMemo(
    () => moduleGate.hasFeatureMap
      ? filterEncounterTabsForFeatures(baseTabs, featureGates)
      : [],
    [baseTabs, featureGates, moduleGate.hasFeatureMap]
  );
  const visibleTabValues = useMemo(() => visibleTabs.map((tab) => tab.value), [visibleTabs]);
  const defaultTab = visibleTabs[0]?.value || 'outpatient';
  const [activeTab, setActiveTab] = useUrlEnumParam({
    param: 'tab',
    values: visibleTabValues,
    defaultValue: defaultTab,
    resetParams: ENCOUNTER_TAB_RESET_PARAMS,
  });
  const typeOptions = useMemo(
    () => filterEncounterTypeOptionsForFeatures(baseTypeOptions, featureGates),
    [baseTypeOptions, featureGates]
  );
  const [showFilters, setShowFilters] = useState(false);
  const [currentPage, setCurrentPage] = useState(persistedEncounterState.currentPage || 1);
  const [filters, setFilters] = useState({
    ...INITIAL_ENCOUNTER_FILTERS,
    ...(persistedEncounterState.filters || {}),
  });

  const queryParams = useMemo(
    () => buildEncounterQueryParams({ activeTab, currentPage, filters }),
    [activeTab, currentPage, filters]
  );

  const {
    data: encountersData,
    isLoading,
    isError,
    error,
    refetch
  } = useEncounters(queryParams, {
    enabled: moduleGate.hasFeatureMap && visibleTabs.length > 0,
  });

  const encounters = encountersData?.results || [];
  const totalCount = encountersData?.count || 0;
  const countExact = encountersData?.count_exact ?? true;
  const resolvedPage = Number(encountersData?.page || currentPage);
  const totalPages = encountersData?.total_pages
    || (countExact ? Math.ceil(totalCount / ENCOUNTER_PAGE_SIZE) : Math.max(1, resolvedPage));
  const hasNextPage = !!encountersData?.next;
  const hasPrevPage = !!encountersData?.previous;
  const canFilter = true;
  const canJumpToPage = !rustV2Mode;
  const hasActiveFilters = canFilter && hasActiveEncounterFilters(filters, activeTab);

  useEffect(() => {
    if (encountersData?.cursor_missing && resolvedPage !== currentPage) {
      setCurrentPage(resolvedPage);
      setPersistedEncounterState({ currentPage: resolvedPage });
    }
  }, [currentPage, encountersData?.cursor_missing, resolvedPage, setPersistedEncounterState]);

  const handleFilterChange = (name, value) => {
    const nextFilters = { ...filters, [name]: value };
    setFilters(nextFilters);
    setCurrentPage(1);
    setPersistedEncounterState({ filters: nextFilters, currentPage: 1 });
  };

  const handleTabChange = (tab) => {
    setActiveTab(tab);
    setCurrentPage(1);
    setPersistedEncounterState({ currentPage: 1 });
  };

  const resetFilters = () => {
    setActiveTab(defaultTab);
    setFilters(INITIAL_ENCOUNTER_FILTERS);
    setCurrentPage(1);
    setPersistedEncounterState({
      filters: INITIAL_ENCOUNTER_FILTERS,
      currentPage: 1,
    });
  };

  const goToPage = (page) => {
    if (page >= 1 && page <= totalPages) {
      setCurrentPage(page);
      setPersistedEncounterState({ currentPage: page });
    }
  };

  return {
    activeTab,
    canFilter,
    canJumpToPage,
    countExact,
    currentPage: resolvedPage,
    encounters,
    error,
    filters,
    hasActiveFilters,
    hasNextPage,
    hasPrevPage,
    isError,
    isFeatureResolving: moduleGate.isResolving,
    isLoading,
    featureError: moduleGate.error,
    featureRefetch: moduleGate.refetch,
    hasFeatureMap: moduleGate.hasFeatureMap,
    navigate,
    refetch,
    showFilters,
    totalCount,
    totalPages,
    statusOptions: rustV2Mode ? RUST_V2_ENCOUNTER_STATUS_OPTIONS : undefined,
    typeOptions,
    visibleTabs,
    goToPage,
    handleFilterChange,
    handleTabChange,
    resetFilters,
    setShowFilters,
  };
}
