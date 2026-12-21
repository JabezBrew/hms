import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useDebounce } from '@/hooks/use-debounce';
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

// Only persist non-identifying filter state in browser history. A private
// search has its own cursor chain and cannot be resumed without the term.
function tableState(filters, page) {
  return {
    currentPage: filters.patient || filters.practitioner ? 1 : page,
    filters: { date: filters.date, status: filters.status },
  };
}

export function useEncounterListController() {
  const navigate = useNavigate();
  const rustV2Mode = isRustV2ApiMode();
  const moduleGate = useDashboardModuleGates();
  const { user } = useAuth();
  const emergency = moduleGate.emergencyEncountersEnabled && canUseEmergencyEncounters(user, 'encounter.view');
  const [persistedEncounterState, setPersistedEncounterState, tableNavigation] = useRouteTableState('encounters:listTable', {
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
  const [filters, setFilters] = useState(() => ({
    ...INITIAL_ENCOUNTER_FILTERS,
    date: persistedEncounterState.filters?.date ?? null,
    status: persistedEncounterState.filters?.status || 'all',
  }));
  const patient = useDebounce(filters.patient, 250);
  const practitioner = useDebounce(filters.practitioner, 250);
  const waitingForSearch = patient !== filters.patient || practitioner !== filters.practitioner;

  const queryParams = useMemo(
    () => buildEncounterQueryParams({ activeTab, currentPage, filters }),
    [activeTab, currentPage, filters]
  );

  const {
    data,
    isLoading: queryLoading,
    isError,
    error,
    refetch
  } = useEncounters(queryParams, {
    enabled: moduleGate.hasFeatureMap && visibleTabs.length > 0 && !waitingForSearch,
  });

  const isLoading = queryLoading || waitingForSearch;
  const encountersData = waitingForSearch ? undefined : data;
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
  const hasActiveFilters = canFilter && (hasActiveEncounterFilters(filters) || activeTab !== defaultTab);

  useEffect(() => {
    if (encountersData?.cursor_missing && resolvedPage !== currentPage) {
      setCurrentPage(resolvedPage);
      setPersistedEncounterState(tableState(filters, resolvedPage));
    }
  }, [currentPage, encountersData?.cursor_missing, filters, resolvedPage, setPersistedEncounterState]);

  const handleTabChange = (tab) => {
    if (!visibleTabValues.includes(tab)) return;
    setActiveTab(tab, tableNavigation(tableState(filters, 1)));
    setCurrentPage(1);
  };

  const handleFilterChange = (name, value) => {
    if (name === 'type') {
      handleTabChange(value);
      return;
    }
    const nextFilters = { ...filters, [name]: value };
    setFilters(nextFilters);
    setCurrentPage(1);
    if (currentPage !== 1 || (name !== 'patient' && name !== 'practitioner')) {
      setPersistedEncounterState(tableState(nextFilters, 1));
    }
  };

  const resetFilters = () => {
    setActiveTab(defaultTab, tableNavigation(tableState(INITIAL_ENCOUNTER_FILTERS, 1)));
    setFilters(INITIAL_ENCOUNTER_FILTERS);
    setCurrentPage(1);
  };

  const goToPage = (page) => {
    if (page >= 1 && page <= totalPages) {
      setCurrentPage(page);
      setPersistedEncounterState(tableState(filters, page));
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
