import { useContext, useLayoutEffect } from 'react';
import { AuthContext } from '@/lib/auth/AuthContext';
import { windowLayoutKey } from './readerLayout';
import { restoreReaderGeometry } from './readerGeometry';

// Keep references inside the chart's visibility and authorization boundary.
export function useChartBounds(panel, { chart, kind, entryId }) {
  const user = useContext(AuthContext)?.user;
  const facilityCode = user?.accessContext?.facility_id ?? user?.facilityCode;
  const id = user?.id;
  useLayoutEffect(() => {
    const node = panel.current;
    let bounds;
    function measure() {
      const { left, right } = chart.getBoundingClientRect();
      const start = Math.max(0, left);
      const end = Math.min(document.documentElement.clientWidth, right);
      if (bounds && bounds.start === start && bounds.end === end && bounds.height === window.innerHeight) return;
      if (bounds && end < bounds.end) {
        node.style.removeProperty('--reader-limit');
        node.style.removeProperty('--minimized-limit');
      }
      bounds = { start, end, height: window.innerHeight };
      const width = Math.max(0, end - start);
      node.style.setProperty('--reader-left', start + 'px');
      node.style.setProperty('--reader-width', width + 'px');
    }

    measure();
    const layoutKey = entryId != null && kind ? windowLayoutKey({ id, facilityCode }, kind, entryId) : null;
    const unbind = restoreReaderGeometry(node, layoutKey, kind);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(chart);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      unbind?.();
    };
  }, [chart, panel, kind, entryId, id, facilityCode]);
}
