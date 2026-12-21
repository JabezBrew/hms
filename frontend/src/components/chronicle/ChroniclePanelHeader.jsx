import X from 'lucide-react/dist/esm/icons/x.js';
import { Button } from '@/components/ui/button';

export function ChroniclePanelHeader({ title, patient, patientName, onClose, closeLabel, renderMobileContextDock }) {
  const code = patient?.local_data?.medical_record_number || patient?.medical_record_number || patient?.mrn;
  return (
    <header className="border-b bg-card px-4 py-3 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-xl text-foreground">{title}</h2>
        <div className="ml-auto flex items-center gap-2">
          {renderMobileContextDock?.()}
          <Button type="button" variant="outline" size="sm" onClick={onClose} aria-label={closeLabel}>
            <X className="size-4" />
            Close
          </Button>
        </div>
      </div>
      <p className="mt-1 flex flex-wrap items-baseline gap-x-3 text-sm [overflow-wrap:anywhere]">
        <span className="font-medium">{patientName}</span>
        {code && <span className="font-mono text-xs text-muted-foreground">MRN {code}</span>}
      </p>
    </header>
  );
}
