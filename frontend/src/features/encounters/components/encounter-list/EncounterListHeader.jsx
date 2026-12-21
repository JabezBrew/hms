import PlusCircle from 'lucide-react/dist/esm/icons/circle-plus.js';
import Filter from 'lucide-react/dist/esm/icons/funnel.js';

import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

export function EncounterListHeader({
  canFilter = true,
  countExact = true,
  currentPage,
  hasActiveFilters,
  expanded,
  isLoading,
  onCreateEncounter,
  onToggleFilters,
  totalCount,
  totalPages,
}) {
  return (
    <header className="bg-card border-b border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-3xl text-foreground tracking-tight">
            Encounters
          </h1>
          <p className="text-muted-foreground text-sm" aria-live="polite">
            {isLoading ? 'Loading encounters…' : `${totalCount}${countExact ? '' : '+'} encounter${totalCount !== 1 ? 's' : ''} found`}
            {!isLoading && countExact && totalPages > 1 && (
              <span className="text-sm ml-2">
                (Page {currentPage} of {totalPages})
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canFilter && (
            <Button
              variant="outline"
              aria-expanded={expanded}
              onClick={onToggleFilters}
              className={cn("text-sm", hasActiveFilters && "border-primary text-primary")}
            >
              <Filter className="size-4" />
              Filters
              {hasActiveFilters && (
                <span className="ml-2 size-2 rounded-full bg-primary" />
              )}
            </Button>
          )}
          <Button onClick={onCreateEncounter} className="text-sm">
            <PlusCircle className="size-4" />
            New Encounter
          </Button>
        </div>
      </div>
    </header>
  );
}
