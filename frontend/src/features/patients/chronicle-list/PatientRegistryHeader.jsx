import Search from 'lucide-react/dist/esm/icons/search.js';
import Filter from 'lucide-react/dist/esm/icons/filter.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import { lazy, Suspense } from 'react';
import { format } from 'date-fns';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';

import {
  ADMISSION_STATUS_OPTIONS,
  RECORD_STATUS_OPTIONS,
  VITAL_STATUS_OPTIONS,
} from './registryConstants';

const PatientRegistryFiltersPanel = lazy(() => import('./PatientRegistryFiltersPanel').then((module) => ({
  default: module.PatientRegistryFiltersPanel,
})));

export function PatientRegistryHeader({ state, handlers }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 border-b border-border bg-card px-4 py-3 sm:px-6">
      <PatientRegistrySearchControls
        searchQuery={state.searchQuery}
        hasSearchQuery={state.hasSearchQuery}
        activeFilterCount={state.activeFilterCount}
        filtersOpen={state.filtersOpen}
        onSearchChange={handlers.onSearchChange}
        onClearSearch={handlers.onClearSearch}
        onToggleFilters={handlers.onToggleFilters}
      />

      {state.filtersOpen && (
        <Suspense fallback={<PatientRegistryFiltersFallback />}>
          <PatientRegistryFiltersPanel
            draftFilters={state.draftFilters}
            onDraftFiltersChange={handlers.onDraftFiltersChange}
            onClearFilters={handlers.onClearFilters}
            onApplyFilters={handlers.onApplyFilters}
          />
        </Suspense>
      )}

      {state.hasActiveFilters && (
        <ActiveFilterChips
          appliedFilters={state.appliedFilters}
          onRemoveFilter={handlers.onRemoveFilter}
          onClearAll={handlers.onClearAll}
        />
      )}
    </div>
  );
}

function PatientRegistryFiltersFallback() {
  return (
    <div
      className="border-t border-border pt-3"
      aria-label="Loading patient directory filters"
    >
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3" aria-hidden="true">
        {Array.from({ length: 5 }, (_, index) => (
          <div key={index} className="space-y-2">
            <div className="h-3 w-24 rounded bg-muted-foreground/20" />
            <div className="h-9 rounded-md border border-border bg-background" />
          </div>
        ))}
      </div>
    </div>
  );
}

function PatientRegistrySearchControls({
  searchQuery,
  hasSearchQuery,
  activeFilterCount,
  filtersOpen,
  onSearchChange,
  onClearSearch,
  onToggleFilters,
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-0 max-w-3xl flex-auto basis-56">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" aria-hidden="true" />
        <Label htmlFor="patient-search" className="sr-only">Search by name, MRN, or NHIS ID</Label>
        <Input
          id="patient-search"
          placeholder="Name, MRN or NHIS ID"
          value={searchQuery}
          onChange={onSearchChange}
          autoComplete="off"
          className="pl-9 pr-10"
        />
        {hasSearchQuery && (
          <button
            type="button"
            onClick={onClearSearch}
            aria-label="Clear search"
            className="absolute right-0 top-0 grid size-10 place-items-center text-muted-foreground hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={onToggleFilters}
          aria-expanded={filtersOpen}
          className="h-10"
        >
          <Filter aria-hidden="true" className="size-4" />
          Filters
          {activeFilterCount > 0 && (
            <Badge variant="secondary" className="ml-2 px-1.5 py-0 text-xs">
              {activeFilterCount}
            </Badge>
          )}
        </Button>
      </div>
    </div>
  );
}

function ActiveFilterChips({
  appliedFilters,
  onRemoveFilter,
  onClearAll,
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {(appliedFilters.admissionStart || appliedFilters.admissionEnd) && (
        <FilterChip
          label={appliedFilters.admissionStart && appliedFilters.admissionEnd
            ? `Admission ${format(appliedFilters.admissionStart, 'MMM d')}-${format(appliedFilters.admissionEnd, 'MMM d')}`
            : appliedFilters.admissionStart
              ? `Admission after ${format(appliedFilters.admissionStart, 'MMM d')}`
              : `Admission before ${format(appliedFilters.admissionEnd, 'MMM d')}`}
          onRemove={() => onRemoveFilter('admissionRange')}
        />
      )}
      {appliedFilters.wardId && (
        <FilterChip
          label={`Ward: ${appliedFilters.wardName || 'Selected'}`}
          onRemove={() => onRemoveFilter('wardId')}
        />
      )}
      {appliedFilters.recordStatus && appliedFilters.recordStatus !== 'all' && (
        <FilterChip
          label={`Record: ${RECORD_STATUS_OPTIONS.find((opt) => opt.value === appliedFilters.recordStatus)?.label || appliedFilters.recordStatus}`}
          onRemove={() => onRemoveFilter('recordStatus')}
        />
      )}
      {appliedFilters.vitalStatus && appliedFilters.vitalStatus !== 'all' && (
        <FilterChip
          label={`Vital: ${VITAL_STATUS_OPTIONS.find((opt) => opt.value === appliedFilters.vitalStatus)?.label || appliedFilters.vitalStatus}`}
          onRemove={() => onRemoveFilter('vitalStatus')}
        />
      )}
      {appliedFilters.admissionStatus !== 'all' && (
        <FilterChip
          label={`Admission: ${ADMISSION_STATUS_OPTIONS.find((opt) => opt.value === appliedFilters.admissionStatus)?.label || appliedFilters.admissionStatus}`}
          onRemove={() => onRemoveFilter('admissionStatus')}
        />
      )}
      {appliedFilters.attending?.id && (
        <FilterChip
          label={`Attending: ${appliedFilters.attending.name || 'Selected clinician'}`}
          onRemove={() => onRemoveFilter('attending')}
        />
      )}
      {(appliedFilters.ageMin || appliedFilters.ageMax) && (
        <FilterChip
          label={`Age ${appliedFilters.ageMin || '0'}-${appliedFilters.ageMax || 'infinity'}`}
          onRemove={() => onRemoveFilter('ageRange')}
        />
      )}
      <Button variant="ghost" size="sm" onClick={onClearAll}>
        Clear all
      </Button>
    </div>
  );
}

function FilterChip({ label, onRemove }) {
  return (
    <Badge variant="secondary" className="max-w-full gap-1 pr-1 text-xs">
      <span className="truncate max-w-[220px]">{label}</span>
      <button
        type="button"
        onClick={onRemove}
        className="grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        aria-label={`Remove ${label}`}
      >
        <X className="size-3" aria-hidden="true" />
      </button>
    </Badge>
  );
}
