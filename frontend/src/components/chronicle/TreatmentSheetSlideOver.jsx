import X from 'lucide-react/dist/esm/icons/x.js';

import { Button } from '@/components/ui/button';
import { TreatmentSheetContent } from '@/features/nursing/components/TreatmentSheetContent';
import { SlideOver } from '@/components/ui/SlideOver';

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

  const title = 'Medication Administration Record';

  return (
    <SlideOver
      open={open}
      onClose={onClose}
      title={title}
      data-chronicle-split=""
      data-chronicle-slideover="open"
      className="lg:max-w-none"
      bodyClassName="overflow-x-hidden overscroll-contain bg-background/40 p-0"
      header={(
        <header className="flex max-h-[40dvh] shrink-0 items-start justify-between gap-2 overflow-y-auto border-b border-border px-4 py-3">
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <h2 className="font-display text-xl text-foreground">{title}</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">{patientName}{patientCode ? ` · ${patientCode}` : null}</p>
          </div>
          <div className="flex shrink-0 flex-col-reverse items-end gap-2 md:flex-row md:items-center">
            {renderMobileContextDock?.()}
            <Button type="button" variant="outline" onClick={onClose}>
              <X aria-hidden="true" />
              Close
            </Button>
          </div>
        </header>
      )}
    >
      <TreatmentSheetContent admissionId={admissionId} patientId={patientId} showHeader={false} />
    </SlideOver>
  );
};

export default TreatmentSheetSlideOver;
