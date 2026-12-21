import X from 'lucide-react/dist/esm/icons/x.js';

import { Button } from '@/components/ui/button';
import { TreatmentSheetContent } from '@/features/nursing/components/TreatmentSheetContent';
import { cn } from '@/lib/utils';

const TreatmentSheetSlideOver = ({
  open,
  onClose,
  renderMobileContextDock,
  patient,
  admission,
}) => {
  const admissionId = admission?.id;
  const patientId = patient?.local_data?.id || patient?.id;
  const patientCode = patient?.local_data?.medical_record_number || patient?.local_data?.patient_code || patient?.medical_record_number || patient?.patient_code;
  const patientName = patient?.local_data?.user_details
    ? `${patient.local_data.user_details.first_name || ''} ${patient.local_data.user_details.last_name || ''}`.trim()
    : patient?.name || patient?.display_name || 'Patient';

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
          'flex flex-col',
          open ? 'translate-x-0 shadow-[var(--shadow-card)]' : 'translate-x-full',
        )}
      >
        <header className="flex items-center justify-between gap-2 border-b border-border bg-card px-4 py-3 sm:px-5">
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <h2 className="font-display text-xl text-foreground">Medication Administration Record</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">{patientName}{patientCode ? ` · ${patientCode}` : null}</p>
          </div>
          <div className="flex shrink-0 flex-col-reverse items-end gap-2 sm:flex-row sm:items-center">
            {renderMobileContextDock?.()}
            <Button variant="outline" size="sm" onClick={onClose}>
              <X className="size-4 mr-1.5" />
              Close
            </Button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-background/40">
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
