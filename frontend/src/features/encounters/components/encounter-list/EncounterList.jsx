import { EncounterFiltersPanel } from './EncounterFiltersPanel';
import { EncounterListErrorState } from './EncounterListErrorState';
import { EncounterListHeader } from './EncounterListHeader';
import { EncounterPagination } from './EncounterPagination';
import { EncounterTabs } from './EncounterTabs';
import { useEncounterListController } from './useEncounterListController';
import { PageState } from '@/shared/components/page/PageState';

export function EncounterList() {
  const controller = useEncounterListController();

  if (controller.isFeatureResolving) {
    return <PageState variant="loading" fullHeight={false} />;
  }

  if (!controller.hasFeatureMap) {
    return (
      <PageState
        variant="error"
        title="Encounters unavailable"
        description={controller.featureError?.message || 'Module entitlements could not be loaded.'}
        action={() => controller.featureRefetch()}
        fullHeight={false}
      />
    );
  }

  if (controller.visibleTabs.length === 0) {
    return (
      <PageState
        variant="empty"
        title="No encounter views enabled"
        description="No encounter views are enabled for this deployment."
        fullHeight={false}
      />
    );
  }

  if (controller.isError) {
    return (
      <EncounterListErrorState
        error={controller.error}
        onRetry={() => controller.refetch()}
      />
    );
  }

  return (
    <div className="min-w-0 bg-transparent">
      <EncounterListHeader
        canFilter={controller.canFilter}
        expanded={controller.showFilters}
        countExact={controller.countExact}
        currentPage={controller.currentPage}
        hasActiveFilters={controller.hasActiveFilters}
        isLoading={controller.isLoading}
        onCreateEncounter={() => controller.navigate('/encounters/new')}
        onToggleFilters={() => controller.setShowFilters(!controller.showFilters)}
        totalCount={controller.totalCount}
        totalPages={controller.totalPages}
      />

      <div className="p-3 space-y-4 sm:p-4">
        {controller.canFilter && controller.showFilters && (
          <EncounterFiltersPanel
            activeTab={controller.activeTab}
            filters={controller.filters}
            hasActiveFilters={controller.hasActiveFilters}
            onFilterChange={controller.handleFilterChange}
            onResetFilters={controller.resetFilters}
            statusOptions={controller.statusOptions}
            typeOptions={controller.typeOptions.filter(([key]) => controller.visibleTabs.some(tab => tab.value === key))}
          />
        )}

        <EncounterTabs
          activeTab={controller.activeTab}
          encounters={controller.encounters}
          isLoading={controller.isLoading}
          onCreateEncounter={() => controller.navigate('/encounters/new')}
          onOpenEncounter={(encounter) => controller.navigate(`/encounters/${encounter.id}`)}
          onTabChange={controller.handleTabChange}
          tabs={controller.visibleTabs}
        />

        <EncounterPagination
          canJumpToPage={controller.canJumpToPage}
          countExact={controller.countExact}
          currentPage={controller.currentPage}
          hasNextPage={controller.hasNextPage}
          hasPrevPage={controller.hasPrevPage}
          isLoading={controller.isLoading}
          onGoToPage={controller.goToPage}
          totalCount={controller.totalCount}
          totalPages={controller.totalPages}
        />
      </div>
    </div>
  );
}
