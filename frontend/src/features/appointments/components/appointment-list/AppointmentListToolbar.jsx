import Filter from 'lucide-react/dist/esm/icons/funnel.js';
import Search from 'lucide-react/dist/esm/icons/search.js';

import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function AppointmentListToolbar({
  filtersState,
  onSearchChange,
  onToggleFilters,
  search,
  showSearch = true,
}) {
  const { hasActiveFilters, showFilters } = filtersState;

  return (
    <div className="flex flex-wrap gap-2">
      {showSearch && (
        <div className="relative min-w-0 flex-[1_1_13rem]">
          <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search appointments"
            placeholder="Search appointments..."
            className="pl-10 text-sm"
            value={search}
            onChange={onSearchChange}
          />
        </div>
      )}

      <Button
        variant="outline"
        onClick={onToggleFilters}
        className={cn(hasActiveFilters && 'border-primary text-primary')}
        aria-expanded={showFilters}
      >
        <Filter className="size-4" />
        Filters
        {hasActiveFilters && <span className="ml-2 size-2 rounded-full bg-primary" />}
      </Button>
    </div>
  );
}
