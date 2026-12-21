import Check from 'lucide-react/dist/esm/icons/check.js';
import Info from 'lucide-react/dist/esm/icons/info.js';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { SearchBar } from '@/components/ui/search-bar';
import { Alert, AlertDescription } from '@/components/ui/alert';

import { wardsApi } from '@/features/wards/api';
import { useAvailableBeds } from '@/features/wards/hooks/useWardQueries';
import { SectionSelector } from './SectionSelector';
import { BedAmenityPicker } from './BedAmenityPicker';

function hasBedRate(bed) {
  return bed.total_rate != null && String(bed.total_rate).trim() !== '' && Number.isFinite(Number(bed.total_rate));
}

export function BedAssignment({
  onBedSelect,
  onWardChange,
  selectedBedId = null,
  wardId = null,
  wardData = null, // Pre-fetched ward data to avoid duplicate API calls
  patientGender = null, // 'M' or 'F'
  showAdvancedFilters = false
}) {
  const contentKey = wardId || 'unscoped';

  return (
    <BedAssignmentContent
      key={contentKey}
      onBedSelect={onBedSelect}
      onWardChange={onWardChange}
      selectedBedId={selectedBedId}
      wardId={wardId}
      wardData={wardData}
      patientGender={patientGender}
      showAdvancedFilters={showAdvancedFilters}
    />
  );
}

const createInitialState = ({ wardId, wardData }) => ({
  wards: wardData ? [wardData] : [],
  selectedWard: wardId || null,
  loading: !wardId,
  searchLoading: false,
  error: null,
  selectedSection: null,
  selectedAmenities: [],
});

function bedAssignmentReducer(state, action) {
  switch (action.type) {
    case 'initial-load-start':
      return { ...state, loading: true, error: null };
    case 'initial-load-success':
      return {
        ...state,
        wards: action.wards,
        loading: false,
        error: null,
      };
    case 'use-prefetched-ward':
      return {
        ...state,
        wards: action.ward ? [action.ward] : state.wards,
        loading: false,
        error: null,
      };
    case 'search-start':
      return { ...state, searchLoading: true, error: null };
    case 'search-success':
      return { ...state, wards: action.wards, searchLoading: false };
    case 'load-error':
      return {
        ...state,
        loading: false,
        searchLoading: false,
        error: 'Failed to load wards. Please try again.',
      };
    case 'select-ward':
      return { ...state, selectedWard: action.wardId, selectedSection: null, selectedAmenities: [] };
    case 'select-section':
      return { ...state, selectedSection: action.sectionId };
    case 'set-amenities':
      return { ...state, selectedAmenities: action.amenities };
    case 'clear-filters':
      return { ...state, selectedSection: null, selectedAmenities: [] };
    default:
      return state;
  }
}

function BedAssignmentContent({
  onBedSelect,
  onWardChange,
  selectedBedId,
  wardId,
  wardData,
  patientGender,
  showAdvancedFilters,
}) {
  const [state, dispatch] = useReducer(
    bedAssignmentReducer,
    { wardId, wardData },
    createInitialState
  );
  const requestIdRef = useRef(0);
  const { wards, selectedWard, loading, searchLoading, error, selectedSection, selectedAmenities } = state;

  const isWardPreSelected = !!wardId;

  // Build filter params for available beds query
  const filterParams = useMemo(() => {
    const params = {
      ward: selectedWard,
      gender: patientGender, // Auto-filters by gender compatibility
    };

    if (selectedSection) {
      params.section = selectedSection;
    }

    if (selectedAmenities.length > 0) {
      // Convert amenity IDs to codes if necessary
      params.amenities = selectedAmenities.join(',');
    }

    return params;
  }, [patientGender, selectedAmenities, selectedSection, selectedWard]);

  // Use the available beds hook with gender filtering
  const {
    data: availableBeds = [],
    isLoading: bedsLoading,
    error: bedsError
  } = useAvailableBeds(filterParams, {
    enabled: !!selectedWard,
  });

  const searchWards = useCallback((searchQuery) => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    dispatch({ type: 'search-start' });

    wardsApi.getWards(searchQuery ? { search: searchQuery } : {})
      .then((data) => {
        if (requestIdRef.current !== requestId) return;
        const wardsArray = Array.isArray(data) ? data : [];
        dispatch({ type: 'search-success', wards: wardsArray });
      })
      .catch(() => {
        if (requestIdRef.current !== requestId) return;
        dispatch({ type: 'load-error' });
      });
  }, []);

  useEffect(() => {
    if (isWardPreSelected) {
      dispatch({ type: 'use-prefetched-ward', ward: wardData });
      return undefined;
    }

    let isCancelled = false;
    dispatch({ type: 'initial-load-start' });

    wardsApi.getWards({})
      .then((data) => {
        if (isCancelled) return;
        const wardsArray = Array.isArray(data) ? data : [];
        dispatch({ type: 'initial-load-success', wards: wardsArray });
      })
      .catch(() => {
        if (isCancelled) return;
        dispatch({ type: 'load-error' });
      });

    return () => {
      isCancelled = true;
    };
  }, [isWardPreSelected, wardData]);

  // Get ward options for search bar
  const wardOptions = useMemo(() => wards.map(ward => ({
    label: ward.name,
    detail: [
      ward.get_ward_type_display || ward.ward_type || ward.code,
      ward.available_beds_count != null && `${ward.available_beds_count} available`,
    ].filter(Boolean).join(' · '),
    value: ward.id
  })), [wards]);

  // Handle ward change
  const handleWardChange = (wardId) => {
    if (wardId !== selectedWard) {
      onBedSelect(null);
      onWardChange?.(wardId);
    }
    dispatch({ type: 'select-ward', wardId });
  };

  // Handle search input change
  const handleSearchInputChange = (value) => {
    searchWards(value);
  };

  const hasAnyRate = availableBeds.some(hasBedRate);
  const chosenBed = availableBeds.find((bed) => bed.id === selectedBedId);

  // Get gender display text
  const getGenderDisplay = () => {
    if (!patientGender) return null;
    return patientGender === 'M' ? 'Male' : 'Female';
  };

  if (loading || bedsLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (error || bedsError) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          <p>{error || bedsError?.message || 'Available beds could not be loaded.'}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => window.location.reload()}
          >
            Reload page
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-4">
      {/* Gender compatibility alert */}
      {patientGender && (
        <Alert>
          <Info className="size-4" aria-hidden="true" />
          <AlertDescription>
            Showing beds compatible with {getGenderDisplay()} patients. Gender-restricted sections are automatically filtered.
          </AlertDescription>
        </Alert>
      )}

      {/* Ward selection */}
      {(!isWardPreSelected || onWardChange) && <div className="space-y-2">
        <label htmlFor="admission-ward" className="text-sm font-medium">
          Ward
        </label>
        <SearchBar
          id="admission-ward"
          options={wardOptions}
          value={selectedWard}
          onChange={handleWardChange}
          onInputChange={handleSearchInputChange}
          placeholder="Search wards"
          emptyMessage="No wards found. Try a different search term."
          isLoading={searchLoading}
        />
      </div>}

      {/* Advanced Filters */}
      {showAdvancedFilters && selectedWard && (
        <div className="space-y-3 p-4 border rounded-lg bg-muted/30">
          <h4 className="text-sm font-semibold">Advanced Filters</h4>

          {/* Section filter */}
          <div className="space-y-2">
            <span className="block text-sm font-medium">Section</span>
            <SectionSelector
              wardId={selectedWard}
              value={selectedSection}
              onValueChange={(sectionId) => dispatch({ type: 'select-section', sectionId })}
              placeholder="All sections..."
            />
          </div>

          {/* Amenities filter */}
          <div className="space-y-2">
            <span className="block text-sm font-medium">Required Amenities</span>
            <BedAmenityPicker
              selectedAmenities={selectedAmenities}
              onSelectionChange={(amenities) => dispatch({ type: 'set-amenities', amenities })}
              mode="filter"
            />
          </div>

          {/* Clear filters */}
          {(selectedSection || selectedAmenities.length > 0) && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => dispatch({ type: 'clear-filters' })}
              className="w-full"
            >
              Clear Filters
            </Button>
          )}
        </div>
      )}

      {/* Bed selection */}
      {selectedWard && <div className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-1 text-sm">
          <h3 className="font-medium">Available beds ({availableBeds.length})</h3>
          {availableBeds.length > 0 && !hasAnyRate && <span className="text-muted-foreground">Nightly rates unavailable</span>}
        </div>

        {/* No compatible beds warning */}
        {patientGender && availableBeds.length === 0 && selectedWard && (
          <Alert variant="destructive">
            <AlertTriangle className="size-4" aria-hidden="true" />
            <AlertDescription>
              No beds available that are compatible with {getGenderDisplay()} patients in this ward.
              {selectedSection || selectedAmenities.length > 0
                ? ' Try adjusting your filters.'
                : ' Try selecting a different ward.'}
            </AlertDescription>
          </Alert>
        )}

        {availableBeds.length === 0 ? (
          !patientGender && <p className="text-sm text-muted-foreground">No available beds match your criteria.</p>
        ) : (
          <div role="group" aria-label="Available beds" className="grid grid-cols-[repeat(auto-fill,minmax(min(7.5rem,100%),1fr))] gap-2">
            {availableBeds.map(bed => (
              <button
                type="button"
                key={bed.id}
                aria-pressed={selectedBedId === bed.id}
                className="flex min-h-11 min-w-0 flex-col items-start justify-center gap-1 rounded-lg border px-3 py-2 text-left text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-pressed:border-primary aria-pressed:bg-secondary aria-pressed:text-primary"
                onClick={() => onBedSelect(selectedBedId === bed.id ? null : bed)}
              >
                <span className="flex w-full items-center justify-between gap-1">
                  <span className="font-mono font-medium [overflow-wrap:anywhere]">{bed.bed_number}</span>
                  {selectedBedId === bed.id && <Check className="size-4 shrink-0" aria-hidden="true" />}
                </span>
                {bed.get_bed_type_display && (
                  <Badge variant="outline" className="max-w-full whitespace-normal text-xs">{bed.get_bed_type_display}</Badge>
                )}
                <span className={hasAnyRate ? 'text-xs text-muted-foreground' : 'sr-only'}>
                  {hasBedRate(bed) ? `$${bed.total_rate}/night` : 'Rate unavailable'}
                </span>
              </button>
            ))}
          </div>
        )}
        {chosenBed && <p role="status" className="text-sm font-medium">Selected bed · {chosenBed.bed_number}</p>}
      </div>}
    </div>
  );
}
