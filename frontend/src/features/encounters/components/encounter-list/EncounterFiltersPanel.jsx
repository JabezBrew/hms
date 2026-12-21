import X from 'lucide-react/dist/esm/icons/x.js';

import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DatePicker } from '@/components/ui/date-picker';
import {
  ENCOUNTER_STATUS_OPTIONS,
  ENCOUNTER_TYPE_OPTIONS,
} from './encounterListConstants';

export function EncounterFiltersPanel({
  activeTab,
  filters,
  hasActiveFilters,
  onFilterChange,
  onResetFilters,
  statusOptions = ENCOUNTER_STATUS_OPTIONS,
  typeOptions = ENCOUNTER_TYPE_OPTIONS,
}) {
  return (
    <div className={cn(
      "bg-card border border-border rounded-xl p-3",
      "animate-chronicle-enter"
    )}>
      <div className="flex flex-wrap items-center justify-between gap-1 mb-3">
        <h3 className="font-display text-lg text-foreground">Filter Encounters</h3>
        {hasActiveFilters && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onResetFilters}
            className="font-mono text-xs text-muted-foreground"
          >
            <X className="size-3 mr-1" />
            Clear All
          </Button>
        )}
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10.75rem),1fr))] gap-3">
        <div className="space-y-2">
          <Label htmlFor="encounter-filter-patient" className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
            Patient
          </Label>
          <Input
            id="encounter-filter-patient"
            placeholder="Name or MRN"
            value={filters.patient}
            onChange={(event) => onFilterChange('patient', event.target.value)}
            className="w-full text-sm"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="encounter-filter-practitioner" className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
            Practitioner
          </Label>
          <Input
            id="encounter-filter-practitioner"
            placeholder="Name or ID"
            value={filters.practitioner}
            onChange={(event) => onFilterChange('practitioner', event.target.value)}
            className="w-full text-sm"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="encounter-filter-date" className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
            Date
          </Label>
          <DatePicker
            id="encounter-filter-date"
            date={filters.date}
            closeOnSelect
            setDate={(date) => onFilterChange('date', date)}
            placeholder="Select date"
            className="w-full text-sm"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="encounter-filter-status" className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
            Status
          </Label>
          <Select
            value={filters.status}
            onValueChange={(value) => onFilterChange('status', value)}
          >
            <SelectTrigger id="encounter-filter-status" className="w-full text-sm">
              <SelectValue placeholder="All statuses" />
            </SelectTrigger>
            <SelectContent>
              {statusOptions.map(([value, label]) => (
                <SelectItem key={value} value={value}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {typeOptions.length > 1 && (
          <div className="space-y-2">
            <Label htmlFor="encounter-filter-type" className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
              Type
            </Label>
            <Select
              value={activeTab}
              onValueChange={(value) => onFilterChange('type', value)}
            >
              <SelectTrigger id="encounter-filter-type" className="w-full text-sm">
                <SelectValue placeholder="All types" />
              </SelectTrigger>
              <SelectContent>
                {typeOptions.map(([value, label]) => (
                  <SelectItem key={value} value={value}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
    </div>
  );
}
