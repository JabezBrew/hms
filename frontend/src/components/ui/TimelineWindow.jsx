import { useCallback, useContext, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import X from 'lucide-react/dist/esm/icons/x.js';
import Minus from 'lucide-react/dist/esm/icons/minus.js';
import Maximize2 from 'lucide-react/dist/esm/icons/maximize-2.js';
import { usePortalVisible } from '@/contexts/PortalVisibility';
import { Button } from './button';
import { UI_Z_INDEX } from './zIndex';
import ReaderResize from './timeline-window/ReaderResize';
import ReaderTitle from './timeline-window/ReaderTitle';
import { useChartBounds } from './timeline-window/useChartBounds';
import { useWindowStack } from './timeline-window/useWindowStack';
import { TimelineWindowPins } from './timeline-window/windowTrigger';
import './timeline-window/TimelineWindow.css';

// Escape transformed timeline rows while staying inside the chart's visibility
// boundary. The feature continues to own the lifetime of its authorized data.
export function TimelineWindow(props) {
  const [chart, setChart] = useState(null);
  const visible = usePortalVisible();
  const pin = useContext(TimelineWindowPins);
  const { entryId } = props;
  useLayoutEffect(() => {
    if (pin && entryId != null) return pin(entryId);
  }, [entryId, pin]);
  const locate = useCallback(node => {
    if (node) setChart(node.closest('.chronicle-record') || document.body);
  }, []);
  return <>
    <span hidden ref={locate} />
    {chart && visible && createPortal(<WindowPanel {...props} chart={chart} />, chart)}
  </>;
}

function WindowPanel({
  chart, title, icon, description, actions, children, onClose, triggerRef,
  kind, entryId, size, role = 'dialog', label = title,
  closeLabel = 'Close', subject = 'window', minimizedTitle = title,
  minimized: controlled, onToggle, focusKey, restoreFocus = true,
}) {
  const [collapsed, setCollapsed] = useState(null);
  const minimized = controlled ?? (collapsed !== null && collapsed.focusKey === focusKey);
  const panel = useRef(null);
  const opener = useRef(null);
  const closeButton = useRef(null);
  const body = useRef(null);
  const bodyId = useId();
  const { active, bringToFront } = useWindowStack(chart, panel);
  useChartBounds(panel, { chart, kind, entryId });

  useLayoutEffect(() => {
    opener.current = triggerRef?.current ?? document.activeElement;
  }, [triggerRef]);

  useLayoutEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
    body.current.scrollTop = 0;
  }, [focusKey]);

  const close = useCallback(() => {
    onClose();
    if (restoreFocus && opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }, [onClose, restoreFocus]);

  // Split editors listen on document. Claim only Escape inside this window.
  useLayoutEffect(() => {
    function escape(event) {
      if (event.key !== 'Escape' || event.repeat || event.isComposing || event.defaultPrevented
        || !panel.current?.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [close]);

  return <section ref={panel} role={role} aria-label={label} tabIndex={-1}
    data-size={size} data-view={minimized ? 'minimized' : 'expanded'}
    onPointerDownCapture={bringToFront} onFocusCapture={bringToFront}
    className={`timeline-window @container/reader ${active ? UI_Z_INDEX.ACTIVE_REFERENCE : UI_Z_INDEX.FLOATING_REFERENCE} print:hidden`}>
    <header className="min-w-0 px-2 py-2 @sm/reader:pl-4">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <ReaderTitle title={minimized ? minimizedTitle : title}
          className="min-w-0 flex-1 font-heading text-base font-semibold @sm/reader:text-lg">
          {icon}
        </ReaderTitle>
        {!minimized && actions}
        <Button type="button" size="icon" variant="ghost" aria-controls={bodyId} aria-expanded={!minimized}
          aria-label={(minimized ? 'Restore ' : 'Minimize ') + subject}
          onClick={onToggle ?? (() => setCollapsed(minimized ? null : { focusKey }))}>
          {minimized ? <Maximize2 aria-hidden="true" /> : <Minus aria-hidden="true" />}
        </Button>
        <Button ref={closeButton} type="button" variant="ghost" size="icon" onClick={close}
          title={'Close ' + subject} aria-label={closeLabel}>
          <X aria-hidden="true" />
        </Button>
      </div>
      {!minimized && description && <div className="mt-1 px-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">{description}</div>}
    </header>
    <div ref={body} id={bodyId} hidden={minimized}
      className="timeline-window-body min-h-0 overflow-y-auto overscroll-contain border-t p-4 [overflow-wrap:anywhere]">
      {children}
    </div>
    {!minimized && <ReaderResize />}
  </section>;
}
