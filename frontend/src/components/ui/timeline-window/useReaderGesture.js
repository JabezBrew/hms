import { useRef } from 'react';
import { MIN_READER_HEIGHT, MIN_READER_WIDTH, saveReaderGeometry } from './readerGeometry';

const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

function placement(handle) {
  const panel = handle.closest('.timeline-window');
  const box = panel.getBoundingClientRect();
  const style = getComputedStyle(panel);
  const top = parseFloat(style.top) || 0;
  // Moving a minimized title must not overwrite the full window position.
  const prefix = panel.dataset.view === 'minimized' ? '--minimized' : '--reader';
  return {
    panel, prefix, edge: handle.dataset.resize,
    x: box.left, y: box.top - top, width: box.width, height: box.height,
    right: document.documentElement.clientWidth || window.innerWidth,
    bottom: window.innerHeight - top - (parseFloat(style.marginBottom) || 0),
    maxHeight: parseFloat(style.maxHeight) || window.innerHeight,
  };
}

// The opposite edge stays fixed, including when the pointer passes a limit.
function resizeAxis(start, size, delta, fromStart, limit, minimum, maximum = limit) {
  const available = fromStart ? start + size : limit - start;
  const next = Math.min(available, maximum, Math.max(minimum, size + (fromStart ? -delta : delta)));
  return [fromStart ? start + size - next : start, next];
}

function adjust(origin, dx, dy) {
  const { panel, prefix, edge, right, bottom, maxHeight } = origin;
  let { x, y, width, height } = origin;
  if (edge) {
    if (/[ew]/.test(edge)) [x, width] = resizeAxis(x, width, dx, edge.includes('w'), right, MIN_READER_WIDTH);
    if (/[ns]/.test(edge)) [y, height] = resizeAxis(y, height, dy, edge.includes('n'), bottom, MIN_READER_HEIGHT, maxHeight);
    panel.dataset.resized = '';
    panel.style.setProperty('--window-width', width + 'px');
    panel.style.setProperty('--window-height', height + 'px');
  } else {
    x = Math.max(0, Math.min(x + dx, right - width));
    y = Math.max(0, Math.min(y + dy, bottom - height));
  }
  panel.style.setProperty(prefix + '-limit', right + 'px');
  panel.style.setProperty(prefix + '-x', x + 'px');
  panel.style.setProperty(prefix + '-y', y + 'px');
}

// Read the layout once per gesture. Pointer motion updates only this window,
// without rendering the timeline or the adjacent draft.
export function useReaderGesture() {
  const drag = useRef(null);
  const moved = useRef(false);

  function start(event) {
    if (event.button !== 0 || event.isPrimary === false || drag.current) return;
    // Retain the caret in the adjacent form and keep tracking beyond the title.
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    moved.current = false;
    drag.current = {
      id: event.pointerId, left: event.clientX, top: event.clientY,
      origin: placement(event.currentTarget),
    };
  }

  function track(event) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    const dx = event.clientX - active.left;
    const dy = event.clientY - active.top;
    if (!moved.current && Math.hypot(dx, dy) < 4) return;
    moved.current = true;
    adjust(active.origin, dx, dy);
  }

  function stop(event) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    drag.current = null;
    if (moved.current && event.type === 'pointerup') saveReaderGeometry(active.origin);
  }

  function reset(event) {
    // Browsers synthesize a click after releasing a captured drag.
    if (moved.current && event.detail !== 0) return;
    const origin = placement(event.currentTarget);
    const { panel, prefix, edge } = origin;
    if (edge) {
      delete panel.dataset.resized;
      panel.style.removeProperty('--window-width');
      panel.style.removeProperty('--window-height');
    } else {
      for (const suffix of ['-x', '-y', '-limit']) panel.style.removeProperty(prefix + suffix);
    }
    saveReaderGeometry(origin);
  }

  function step(event) {
    const direction = directions[event.key];
    if (!direction || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const amount = event.shiftKey ? 48 : 12;
    const origin = placement(event.currentTarget);
    adjust(origin, direction[0] * amount, direction[1] * amount);
    saveReaderGeometry(origin);
  }

  return {
    onPointerDown: start, onPointerMove: track, onPointerUp: stop,
    onPointerCancel: stop, onLostPointerCapture: stop, onKeyDown: step, onClick: reset,
  };
}
