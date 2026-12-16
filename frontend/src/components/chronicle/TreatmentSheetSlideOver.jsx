import X from 'lucide-react/dist/esm/icons/x.js';

import { Button } from '@/components/ui/button';
import { TreatmentSheetContent } from '@/features/nursing/components/TreatmentSheetContent';
import { cn } from '@/lib/utils';

const TreatmentSheetSlideOver = ({
  open,
  onClose,
  patient,
  admission,
}) => {
  const admissionId = admission?.id;
  const patientId = patient?.local_data?.id || patient?.id;
  const patientName = patient?.local_data?.user_details
    ? `${patient.local_data.user_details.first_name || ''} ${patient.local_data.user_details.last_name || ''}`.trim()
    : patient?.name || 'Patient';

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-[99] bg-foreground/25 backdrop-blur-[1px] transition-opacity"
          onClick={onClose}
          aria-hidden="true"
        />
      )}
      <div
        data-chronicle-slideover={open ? 'open' : 'closed'}
        className={cn(
          'fixed inset-y-0 right-0 z-[100] w-full xl:w-4/5 bg-card border-l border-border',
          'transform transition-transform duration-300 ease-in-out',
          'flex flex-col shadow-[var(--shadow-card)]',
          open ? 'translate-x-0' : 'translate-x-full',
        )}
      >
        <header className="flex items-center justify-between px-6 py-4 border-b border-border bg-card">
          <div>
            <h2 className="font-display text-xl text-foreground">Medication Administration Record</h2>
            <p className="font-mono text-xs text-muted-foreground mt-0.5">{patientName}</p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={onClose}
          >
            <X className="size-4 mr-1.5" />
            Close
          </Button>
        </header>

        <div className="flex-1 overflow-y-auto bg-background/40">
          {open && <TreatmentSheetContent
            admissionId={admissionId}
            patientId={patientId}
            showHeader={false}
          />}
        </div>
      </div>
    </>
  );
};

export default TreatmentSheetSlideOver;
