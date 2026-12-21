import { useLayoutEffect, useRef, useState } from 'react';
import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.js';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import { cn } from '@/lib/utils';
import './table-viewport.css';

function overflowEdges(viewport) {
  const remaining = viewport.scrollWidth - viewport.clientWidth;
  if (remaining <= 1) return undefined;
  // Safari can report elastic overscroll and fractional offsets at the edges.
  const offset = Math.abs(viewport.scrollLeft);
  if (offset <= 1) return 'end';
  return remaining - offset <= 1 ? 'start' : 'both';
}

// Keep the cue outside the row collection. Never clone cells or their patient
// content. stickyColumn is the one-based position of the identifying column.
export function TableViewport({ children, className, stickyColumn, viewportRef, ...props }) {
  const localRef = useRef(null);
  const scrollRef = viewportRef ?? localRef;
  const [overflow, setOverflow] = useState();

  useLayoutEffect(() => {
    const viewport = scrollRef.current;
    const table = viewport.querySelector(':scope > table, :scope > [role="table"]');
    const update = () => setOverflow(overflowEdges(viewport));
    update();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    observer?.observe(viewport);
    if (table) observer?.observe(table);
    viewport.addEventListener('scroll', update, { passive: true });
    return () => {
      observer?.disconnect();
      viewport.removeEventListener('scroll', update);
    };
  }, [scrollRef]);

  const move = (direction) => {
    const viewport = scrollRef.current;
    const sign = getComputedStyle(viewport).direction === 'rtl' ? -1 : 1;
    viewport.scrollBy({ left: sign * direction * Math.floor(viewport.clientWidth / 2) });
  };

  return (
    <div
      {...props}
      ref={scrollRef}
      className={cn('hms-table-viewport', className)}
      data-sticky-column={stickyColumn}
      data-overflow={overflow}
    >
      {overflow && (
        <div className="hms-table-scroll-controls">
          <button type="button" aria-label="Scroll to earlier columns" disabled={overflow === 'end'} onClick={() => move(-1)}>
            <ChevronLeft aria-hidden="true" size={16} />
          </button>
          <span>Scroll columns</span>
          <button type="button" aria-label="Scroll to later columns" disabled={overflow === 'start'} onClick={() => move(1)}>
            <ChevronRight aria-hidden="true" size={16} />
          </button>
        </div>
      )}
      {children}
    </div>
  );
}
