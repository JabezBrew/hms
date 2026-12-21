import { useRef } from 'react';
import { TimelineWindow } from '@/components/ui/TimelineWindow';
import { useTimelineWindow } from '@/components/ui/timeline-window/windowTrigger';

export function LabWindowAction({ className, label, trigger, children, ...windowProps }) {
  const { open, setOpen, focusKey } = useTimelineWindow();
  const button = useRef(null);
  return (
    <>
      <button type="button" ref={button} className={className} aria-label={label}
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        {trigger}
      </button>
      {open && (
        <TimelineWindow {...windowProps} triggerRef={button} focusKey={focusKey} onClose={() => setOpen(false)}>
          {children}
        </TimelineWindow>
      )}
    </>
  );
}
