import { Badge } from '@/components/ui/badge';
import { TabsList, TabsTrigger } from '@/components/ui/tabs';

export function StaffStepNavigation({ stepDefs, stepErrorCounts }) {
  return (
    <TabsList aria-label="Staff registration steps" className="mb-2 h-auto w-full flex-wrap gap-1">
      {stepDefs.map((step, idx) => {
        const count = stepErrorCounts[step.key] || 0;
        return (
          <TabsTrigger key={step.key} value={step.key} className="h-8 px-2 text-xs @lg/staff-form:text-sm">
            <span className="hidden size-5 items-center justify-center rounded-full border border-border bg-card text-xs @lg/staff-form:inline-flex">
              {idx + 1}
            </span>
            {step.label}
            {count > 0 && (
              <Badge variant="destructive" className="h-5 px-1.5 text-xs">
                {count}
                <span className="sr-only"> validation errors</span>
              </Badge>
            )}
          </TabsTrigger>
        );
      })}
    </TabsList>
  );
}
