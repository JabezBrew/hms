import Sparkles from 'lucide-react/dist/esm/icons/sparkles.js'
import X from 'lucide-react/dist/esm/icons/x.js'

import { SlideOver } from '@/components/ui/SlideOver'
import { Button } from '@/components/ui/button'

import ChronicleCopilotPanel from '@/features/patients/components/ChronicleCopilotPanel'

export default function ChronicleCopilotSlideOver({
  open,
  onClose,
  patientId,
  encounterId = null,
  patientName = 'Patient',
}) {
  return (
    <SlideOver
      data-chronicle-split=""
      open={open}
      onClose={onClose}
      title="Ask Chronicle"
      header={(
        <header className="border-b border-border bg-card px-6 py-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="rounded-lg bg-secondary p-2">
                <Sparkles className="size-5 text-primary" />
              </div>
              <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                <h2 className="font-display text-xl text-foreground">Ask Chronicle</h2>
                <p className="max-w-md text-sm text-muted-foreground">
                  Advisory AI support for {patientName}. Always validate with full chart review.
                </p>
              </div>
            </div>

            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="shrink-0"
              onClick={onClose}
              aria-label="Close Ask Chronicle"
            >
              <X className="size-4" />
            </Button>
          </div>
        </header>
      )}
      bodyClassName="px-4 py-5 sm:px-6"
    >
      <ChronicleCopilotPanel
        patientId={patientId}
        encounterId={encounterId}
        patientName={patientName}
        variant="plain"
        showHeading={false}
      />
    </SlideOver>
  )
}
