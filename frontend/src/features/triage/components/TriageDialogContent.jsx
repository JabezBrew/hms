import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

// Keep the patient and identifier in view as the form or recovery steps scroll.
export function TriageDialogContent({ title, entry, className, children, footer, ...props }) {
  return (
    <DialogContent
      {...props}
      className={cn(
        'max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] gap-3 p-4 sm:p-5',
        footer ? 'grid-rows-[auto_minmax(0,1fr)_auto]' : 'grid-rows-[auto_minmax(0,1fr)]',
        className,
      )}
    >
      <DialogHeader className="gap-1 border-b pb-3 pr-6 text-left">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="flex flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere]">
          <span className="font-semibold text-foreground">{entry.patient_name}</span>
          {entry.patient_identifier && <span className="font-mono text-xs">{entry.patient_identifier}</span>}
        </DialogDescription>
      </DialogHeader>
      <div className="-mx-1 min-h-0 space-y-3 overflow-y-auto p-1">
        {children}
      </div>
      {footer}
    </DialogContent>
  );
}
