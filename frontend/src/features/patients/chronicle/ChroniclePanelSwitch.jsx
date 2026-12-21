import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { UI_Z_INDEX } from '@/components/ui/zIndex';
import { cn } from '@/lib/utils';
import './split-workspace.css';

// Both panes stay mounted. This switch only changes which one a narrow screen
// exposes, so a chart lookup cannot reset a form, its caret or either scroll area.
export function ChroniclePanelSwitch({ patient }) {
  const [reading, setReading] = useState(false);
  const panelFocus = useRef(null);

  return (
    <div className={cn('chronicle-panel-switch print:hidden', UI_Z_INDEX.SLIDE_OVER)}
      data-reading-chart={reading ? 'true' : 'false'}>
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{patient.name}</p>
        <p className="truncate font-mono text-xs text-muted-foreground">{patient.code}</p>
      </div>
      <Button type="button" variant="outline"
        onPointerDown={() => {
          if (!reading) panelFocus.current = document.activeElement?.closest('[data-slide-over="panel"]') ? document.activeElement : null;
        }}
        onClick={() => {
          setReading(!reading);
          if (reading) {
            const target = panelFocus.current;
            panelFocus.current = null;
            if (target) requestAnimationFrame(() => {
              if (target.isConnected && target.getClientRects().length && !target.closest('[inert], [aria-hidden="true"]')) {
                target.focus({ preventScroll: true });
              }
            });
          }
        }}>
        {reading ? 'Return to panel' : 'View chart'}
      </Button>
    </div>
  );
}
