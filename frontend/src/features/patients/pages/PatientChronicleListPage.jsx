/* oxlint-disable react-doctor/prefer-useReducer -- The page owns independent search, pagination, and filter panel state; a reducer would not encode a shared transition invariant. */
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';

import { PatientRegistryHeader } from '@/features/patients/chronicle-list/PatientRegistryHeader';
import {
  PatientListRefreshButton,
  SearchResultsSection,
} from '@/features/patients/chronicle-list/SearchResultsSection';
import {
  DIRECTORY_SECTION_LABELS,
  DEFAULT_SEARCH_ORDERING,
  SEARCH_TABLE_PAGE_SIZE,
} from '@/features/patients/chronicle-list/registryConstants';
import {
  buildSearchParams,
  buildSearchResultMeta,
  countActiveFilters,
  createEmptyFilters,
  getAgeRangeError,
  getPatientId,
} from '@/features/patients/chronicle-list/registryHelpers';
import { patientAliasOpensChronicle } from '@/features/patients/chronicleAccess';
import { prefetchPatientChronicleData } from '@/features/patients/prefetch';
import { usePatientSearch } from '@/features/patients/hooks/usePatientQueries';
import { useDebounce } from '@/hooks/use-debounce';
import { useSystemCapabilities } from '@/hooks/useSystemQueries';
import { useAuth } from '@/lib/auth';
import { createReturnToLocation } from '@/shared/lib/returnTo';
import { normalizeApiResults } from '@/lib/utils';
import { getV2ReadOwnerEpoch, subscribeV2ClientScope } from '@/lib/api/v2/session';
import { subscribeNetworkOwner } from '@/lib/api/v2/networkAccessGuard';
import { PageState } from '@/shared/components/page/PageState';
import { PageShell } from '@/shared/components/page/PageShell';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { ROLE_GROUPS, ROLES } from '@/shared/constants/roles';
import { useUrlEnumParam } from '@/shared/hooks/useUrlEnumParam';
import { userHasCapability } from '@/shared/lib/access';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { usePageMeta } from '@/shared/hooks/usePageMeta';

// Browser history may survive a restart. Keep only an opaque return handle
// there and discard in-memory searches on transport or authority changes.
const directoryVisits = new Map();
let visitOwner = getV2ReadOwnerEpoch();
function clearChangedOwner() {
  const owner = getV2ReadOwnerEpoch();
  if (owner !== visitOwner) {
    directoryVisits.clear();
    visitOwner = owner;
  }
}
subscribeV2ClientScope(clearChangedOwner);
subscribeNetworkOwner(clearChangedOwner);

function parseFilterDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function hydrateFilters(value) {
  const emptyFilters = createEmptyFilters();
  if (!value || typeof value !== 'object') {
    return emptyFilters;
  }
  return {
    ...emptyFilters,
    recordStatus: typeof value.recordStatus === 'string' ? value.recordStatus : emptyFilters.recordStatus,
    vitalStatus: typeof value.vitalStatus === 'string' ? value.vitalStatus : emptyFilters.vitalStatus,
    admissionStart: parseFilterDate(value.admissionStart),
    admissionEnd: parseFilterDate(value.admissionEnd),
    wardId: typeof value.wardId === 'string' ? value.wardId : '',
    wardName: typeof value.wardName === 'string' ? value.wardName : '',
    admissionStatus: typeof value.admissionStatus === 'string' ? value.admissionStatus : 'all',
    attending: value.attending?.id
      ? { id: value.attending.id, name: value.attending.name || '' }
      : null,
    ageMin: String(value.ageMin ?? ''),
    ageMax: String(value.ageMax ?? ''),
  };
}

function hydrateRegistryState(locationState) {
  const saved = locationState?.patientRegistryState;
  // Older history entries carried literal search terms without an owner.
  // Only a live visit can restore a search, including its pagination.
  const fromMemory = typeof saved === 'string';
  const persisted = fromMemory
    ? (getV2ReadOwnerEpoch() === visitOwner && directoryVisits.get(saved))
    : saved;
  if (!persisted || typeof persisted !== 'object') {
    return {
      searchQuery: '',
      searchOrdering: DEFAULT_SEARCH_ORDERING,
      searchPage: 1,
      draftFilters: createEmptyFilters(),
      appliedFilters: createEmptyFilters(),
    };
  }
  const searchPage = !fromMemory && persisted.searchQuery
    ? 1
    : Number.parseInt(String(persisted.searchPage || 1), 10);
  const appliedFilters = hydrateFilters(persisted.appliedFilters);
  const invalidRange = Boolean(getAgeRangeError(appliedFilters));
  return {
    searchQuery: fromMemory && typeof persisted.searchQuery === 'string' ? persisted.searchQuery : '',
    searchOrdering: typeof persisted.searchOrdering === 'string'
      ? persisted.searchOrdering
      : DEFAULT_SEARCH_ORDERING,
    searchPage: !invalidRange && Number.isFinite(searchPage) && searchPage > 0 ? searchPage : 1,
    // Let the user correct a range saved by an older client without replaying it.
    filtersOpen: invalidRange,
    draftFilters: invalidRange ? appliedFilters : hydrateFilters(persisted.draftFilters),
    appliedFilters: invalidRange ? { ...appliedFilters, ageMin: '', ageMax: '' } : appliedFilters,
  };
}

const MyPatientsPage = lazy(() => import('./MyPatientsPage'));
const DIRECTORY_TABS = ['all', 'mine'];

export default function PatientChronicleListPage() {
  const { user } = useAuth();
  const { state } = useLocation();
  const [tab, setTab] = useUrlEnumParam({ param: 'tab', values: DIRECTORY_TABS, defaultValue: 'all' });
  function selectList(next) {
    const handle = state?.patientRegistryState;
    setTab(next, () => ({
      state: directoryVisits.has(handle) ? { patientRegistryState: handle } : null,
      preventScrollReset: true,
    }));
  }
  const rust = isRustV2ApiMode();
  // The directory route already fetched deployment features. A direct tab
  // link must respect the same Chronicle entitlement as the old URL.
  const { data } = useSystemCapabilities({ enabled: false });
  const chronicleEnabled = data?.features?.patient_chronicle === true;
  const canViewMine = chronicleEnabled && (rust
    ? canAccessPath(user, '/patients/my-patients')
    : ROLE_GROUPS.MY_PATIENTS.includes(user?.role) || user?.role === ROLES.ADMIN);
  const canRegister = rust
    ? userHasCapability(user, 'patient.create') && canAccessPath(user, '/patients/find-or-register')
    : [ROLES.ADMIN, ROLES.RECEPTIONIST].includes(user?.role);
  const pageMeta = usePageMeta({
    title: 'Patient Directory | Hospital Management System',
    breadcrumbs: [{ label: 'Patient Directory', path: '/patients' }],
  });
  const registration = canRegister && (
    <Button asChild>
      <Link to="/patients/find-or-register">
        <Plus aria-hidden="true" className="size-4" />
        Register patient
      </Link>
    </Button>
  );

  return (
    <PageShell>
      {pageMeta}
      <PageHeader title="Patient Directory" actions={registration} />
      {canViewMine ? (
        <Tabs value={tab} onValueChange={selectList} className="gap-0">
          <TabsList aria-label="Patient lists" className="mx-4 mt-3 sm:mx-6">
            <TabsTrigger value="all">All Patients</TabsTrigger>
            <TabsTrigger value="mine">My Patients</TabsTrigger>
          </TabsList>
          <TabsContent value="all"><PatientDirectory chronicleEnabled /></TabsContent>
          <TabsContent value="mine">
            <Suspense fallback={<PageState variant="loading" title="Loading patients" fullHeight={false} />}>
              <MyPatientsPage onBrowseDirectory={() => selectList('all')} />
            </Suspense>
          </TabsContent>
        </Tabs>
      ) : <PatientDirectory chronicleEnabled={chronicleEnabled} />}
    </PageShell>
  );
}

// Only the selected list mounts its query. Directory search state stays in
// memory when switching tabs, with just the opaque visit handle in history.
function PatientDirectory({ chronicleEnabled }) {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    pathname,
    search: routeSearch,
    state: routeState,
  } = location;
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canOpenChronicle = chronicleEnabled && patientAliasOpensChronicle(user);
  const [initialRegistryState] = useState(() => hydrateRegistryState(routeState));
  const [searchQuery, setSearchQuery] = useState(initialRegistryState.searchQuery);
  const [searchOrdering, setSearchOrdering] = useState(initialRegistryState.searchOrdering);
  const [searchPage, setSearchPage] = useState(initialRegistryState.searchPage);
  const [filtersOpen, setFiltersOpen] = useState(initialRegistryState.filtersOpen ?? false);
  const [draftFilters, setDraftFilters] = useState(initialRegistryState.draftFilters);
  const [appliedFilters, setAppliedFilters] = useState(initialRegistryState.appliedFilters);
  const [visit] = useState(() => ({
    handle: typeof routeState?.patientRegistryState === 'string' && directoryVisits.has(routeState.patientRegistryState)
      ? routeState.patientRegistryState
      : crypto.getRandomValues(new Uint32Array(4)).join('-'),
    owner: getV2ReadOwnerEpoch(),
  }));
  const debouncedSearchQuery = useDebounce(searchQuery, 300);
  const searchPending = searchQuery !== debouncedSearchQuery;
  const effectiveSearchQuery = debouncedSearchQuery.length >= 2 ? debouncedSearchQuery : '';
  const activeFilterCount = useMemo(() => countActiveFilters(appliedFilters), [appliedFilters]);
  const hasActiveFilters = activeFilterCount > 0;
  useEffect(() => {
    if (visit.owner !== getV2ReadOwnerEpoch()) return;
    directoryVisits.set(visit.handle, {
      searchQuery,
      searchOrdering,
      searchPage,
      draftFilters,
      appliedFilters,
    });
    if (directoryVisits.size > 8) directoryVisits.delete(directoryVisits.keys().next().value);
  }, [appliedFilters, draftFilters, searchOrdering, searchPage, searchQuery, visit]);

  useEffect(() => {
    if (routeState?.patientRegistryState === visit.handle) return;
    navigate(`${pathname}${routeSearch}`, {
      replace: true,
      state: { ...routeState, patientRegistryState: visit.handle },
      preventScrollReset: true,
    });
  }, [navigate, pathname, routeState, routeSearch, visit]);

  const baseSearchParams = useMemo(
    () => buildSearchParams(debouncedSearchQuery, appliedFilters),
    [debouncedSearchQuery, appliedFilters]
  );

  const searchParams = useMemo(
    () => ({
      ...baseSearchParams,
      ordering: searchOrdering,
      page: searchPage,
      page_size: SEARCH_TABLE_PAGE_SIZE,
    }),
    [baseSearchParams, searchOrdering, searchPage]
  );

  const {
    data: searchResults,
    isLoading: isSearchLoading,
    isPlaceholderData,
    error: searchError,
    refetch: refetchSearch,
  } = usePatientSearch(searchParams, { directory: true, searchPending });
  const isPreviousPage = Boolean(isPlaceholderData || searchPending);

  const hasSearchQuery = searchQuery.length > 0;
  const searchPatients = useMemo(() => searchError ? [] : normalizeApiResults(searchResults), [searchError, searchResults]);
  const searchMeta = useMemo(() => buildSearchResultMeta({
    searchResults,
    searchPage,
    searchPatients,
  }), [searchPage, searchPatients, searchResults]);

  const handleSearchChange = (event) => {
    setSearchQuery(event.target.value);
    setSearchPage(1);
  };

  const handleClearSearch = () => {
    setSearchQuery('');
    setSearchPage(1);
  };

  const handleApplyFilters = () => {
    if (getAgeRangeError(draftFilters)) return;
    setAppliedFilters(draftFilters);
    setSearchPage(1);
    setFiltersOpen(false);
  };

  const handleClearFilters = () => {
    const emptyFilters = createEmptyFilters();
    setDraftFilters(emptyFilters);
    setAppliedFilters(emptyFilters);
    setSearchPage(1);
  };

  const handleClearAll = () => {
    const emptyFilters = createEmptyFilters();
    setDraftFilters(emptyFilters);
    setSearchQuery('');
    setAppliedFilters(emptyFilters);
    setSearchPage(1);
  };

  const handleRemoveFilter = (key) => {
    const cleared = {
      ...appliedFilters,
      ...(key === 'recordStatus' ? { recordStatus: 'all' } : {}),
      ...(key === 'vitalStatus' ? { vitalStatus: 'all' } : {}),
      ...(key === 'admissionRange' ? { admissionStart: null, admissionEnd: null } : {}),
      ...(key === 'ageRange' ? { ageMin: '', ageMax: '' } : {}),
      ...(key === 'wardId' ? { wardId: '', wardName: '' } : {}),
      ...(key === 'admissionStatus' ? { admissionStatus: 'all' } : {}),
      ...(key === 'attending' ? { attending: null } : {}),
    };
    setDraftFilters(cleared);
    setAppliedFilters(cleared);
    setSearchPage(1);
  };

  const handleOpenPatient = (patient) => {
    if (isPreviousPage) return;
    const patientId = getPatientId(patient);
    if (patientId) {
      if (canOpenChronicle) {
        prefetchPatientChronicleData(queryClient, patientId, { mode: 'navigation' });
      }
      navigate(`/patients/${patientId}/${canOpenChronicle ? 'chronicle' : 'profile'}`, {
        state: {
          returnTo: createReturnToLocation({
            ...location,
            state: { ...routeState, patientRegistryState: visit.handle },
          }),
        },
      });
    }
  };

  const handlePointerDownPatient = (patient) => {
    if (isPreviousPage) return;
    const patientId = getPatientId(patient);
    if (patientId && canOpenChronicle) {
      prefetchPatientChronicleData(queryClient, patientId, { mode: 'navigation' });
    }
  };

  const handleSearchOrderingChange = (field) => {
    const currentField = searchOrdering.startsWith('-') ? searchOrdering.slice(1) : searchOrdering;
    const nextOrdering = currentField !== field
      ? field
      : (searchOrdering.startsWith('-') ? field : `-${field}`);
    setSearchOrdering(nextOrdering);
    setSearchPage(1);
  };

  const handleSearchPageChange = (nextPage) => {
    if (isPreviousPage || !Number.isFinite(nextPage)) return;
    const maxPage = searchMeta.pagination.totalResultsExact
      ? searchMeta.pagination.totalPages
      : (searchMeta.pagination.hasNextPage ? searchMeta.currentPage + 1 : searchMeta.currentPage);
    const boundedPage = Math.min(Math.max(nextPage, 1), Math.max(maxPage, 1));
    setSearchPage(boundedPage);
  };

  const handleToggleFilters = () => {
    setFiltersOpen((open) => {
      const nextOpen = !open;
      if (nextOpen) {
        setDraftFilters(appliedFilters);
      }
      return nextOpen;
    });
  };

  const listHeaderLabel = effectiveSearchQuery
    ? DIRECTORY_SECTION_LABELS.search
    : (hasActiveFilters ? DIRECTORY_SECTION_LABELS.filtered : DIRECTORY_SECTION_LABELS.recent);

  return (
    <>
      <PatientRegistryHeader
        state={{
          searchQuery,
          hasSearchQuery,
          filtersOpen,
          activeFilterCount,
          draftFilters,
          appliedFilters,
          hasActiveFilters,
        }}
        handlers={{
          onSearchChange: handleSearchChange,
          onClearSearch: handleClearSearch,
          onToggleFilters: handleToggleFilters,
          onDraftFiltersChange: setDraftFilters,
          onClearFilters: handleClearFilters,
          onApplyFilters: handleApplyFilters,
          onRemoveFilter: handleRemoveFilter,
          onClearAll: handleClearAll,
        }}
      />

      <div
        data-perf-ready={isSearchLoading || isPreviousPage || searchError ? undefined : 'patient-registry'}
        className="space-y-2 px-4 py-2 sm:px-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div aria-live="polite" className="flex items-center gap-2 text-muted-foreground">
            <h2 className="font-heading text-sm font-medium text-foreground">
              {isPreviousPage ? 'Updating patient list…' : listHeaderLabel}
            </h2>
            {!isSearchLoading && !isPreviousPage && !searchError && searchMeta.totalLabel ? (
              <span className="text-xs">({searchMeta.totalLabel})</span>
            ) : null}
          </div>
          {!searchError && <PatientListRefreshButton onRefresh={searchPending ? undefined : refetchSearch} />}
        </div>
        {searchError ? (
          <PageState variant="error" title="Patient list unavailable" fullHeight={false} action={() => refetchSearch()} />
        ) : (
          <div aria-busy={isPreviousPage} inert={isPreviousPage ? '' : undefined} className={isPreviousPage ? 'opacity-60' : undefined}>
            <SearchResultsSection
              patients={searchPatients}
              canOpenChronicle={canOpenChronicle}
              isPreviousPage={isPreviousPage}
              isLoading={isSearchLoading || (searchPending && !searchResults)}
              hasSearchQuery={Boolean(effectiveSearchQuery)}
              hasActiveFilters={hasActiveFilters}
              ordering={searchOrdering}
              onOrderingChange={handleSearchOrderingChange}
              pagination={searchMeta.pagination}
              onPageChange={handleSearchPageChange}
              onOpenPatient={handleOpenPatient}
              onPointerDownPatient={handlePointerDownPatient}
            />
          </div>
        )}
      </div>
    </>
  );
}
