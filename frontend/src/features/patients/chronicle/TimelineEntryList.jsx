import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { defaultRangeExtractor, measureElement, useWindowVirtualizer } from '@tanstack/react-virtual';
import { TimelineWindowPins } from '@/components/ui/timeline-window/windowTrigger';
import TimelineEntry from '@/components/chronicle/TimelineEntry';

const ESTIMATED_HEIGHT = 120;
const entryKey = entry => `${entry.entry_type || entry.type}:${entry.id}`;

function measureCard(element, change, virtualizer) {
  const height = measureElement(element, change, virtualizer);
  // Focus view and the narrow-screen note editor hide the record without
  // unmounting it. A zero measurement would collapse the return position.
  if (height) return height;
  return virtualizer.getVirtualItems().find(item => item.index === Number(element.dataset.index))?.size
    ?? ESTIMATED_HEIGHT;
}

function useListLayout(list, enabled) {
  const [offset, setOffset] = useState(0);
  const [printing, setPrinting] = useState(false);
  useLayoutEffect(() => {
    if (!enabled) return;
    const node = list.current;
    const measure = () => {
      if (node.getClientRects().length) {
        setOffset(Math.round(node.getBoundingClientRect().top + window.scrollY));
      }
    };
    // Earlier visits expand independently, shifting the document origin of
    // every list below them even when those lists haven't changed size.
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(document.body);
    measure();
    const beforePrint = () => flushSync(() => setPrinting(true));
    const afterPrint = () => setPrinting(false);
    window.addEventListener('beforeprint', beforePrint);
    window.addEventListener('afterprint', afterPrint);
    return () => {
      observer.disconnect();
      window.removeEventListener('beforeprint', beforePrint);
      window.removeEventListener('afterprint', afterPrint);
    };
  }, [enabled, list]);
  return { offset, printing };
}

export default function TimelineEntryList({ entries, actions }) {
  const list = useRef(null);
  const [anchor, setAnchor] = useState(null);
  const [references, setReferences] = useState(() => new Map());
  const pin = useCallback(id => {
    setReferences(current => new Map(current).set(id, (current.get(id) ?? 0) + 1));
    return () => setReferences(current => {
      const next = new Map(current);
      const count = next.get(id);
      if (count > 1) next.set(id, count - 1);
      else next.delete(id);
      return next;
    });
  }, []);
  // Without ResizeObserver a note can grow over the following entry.
  const longList = entries.length > 40 && typeof ResizeObserver === 'function';
  const { offset, printing } = useListLayout(list, longList);
  const windowed = longList && !printing;
  const getItemKey = useCallback(index => entryKey(entries[index]), [entries]);
  // Keep the exact trigger alive for focus restoration after the reader
  // closes. Do not tear down an authorized expanded note just on scroll.
  const pinned = useMemo(() => {
    const indices = [];
    if (longList) entries.forEach((entry, index) => {
      if (references.has(entry.id) || actions.expandedNoteIds.has(String(entry.id)) || entryKey(entry) === anchor) indices.push(index);
    });
    return indices;
  }, [actions.expandedNoteIds, anchor, entries, longList, references]);
  const rangeExtractor = useCallback(range => {
    const visible = defaultRangeExtractor(range);
    return pinned.length ? [...new Set([...visible, ...pinned])].sort((a, b) => a - b) : visible;
  }, [pinned]);
  const virtualizer = useWindowVirtualizer({
    enabled: windowed,
    count: entries.length,
    estimateSize: () => ESTIMATED_HEIGHT,
    initialRect: { width: 0, height: 720 },
    getItemKey,
    scrollMargin: offset,
    measureElement: measureCard,
    rangeExtractor,
    overscan: 5,
  });
  function rememberTrigger(event) {
    const card = event.target.closest('article[data-index]');
    if (card?.parentElement === list.current) setAnchor(getItemKey(Number(card.dataset.index)));
  }
  const rows = windowed ? virtualizer.getVirtualItems() : entries.map((_, index) => ({ index }));
  return (
    <div
      ref={list}
      className="relative"
      onFocusCapture={rememberTrigger}
      onPointerDownCapture={rememberTrigger}
      style={windowed ? { height: virtualizer.getTotalSize() } : undefined}
    >
      <TimelineWindowPins.Provider value={longList ? pin : null}>
        {rows.map(({ index, start }) => (
          <TimelineEntry
            key={getItemKey(index)}
            entry={entries[index]}
            index={index}
            virtualRow={windowed ? {
              count: entries.length,
              measure: virtualizer.measureElement,
              offset: start - offset,
            } : undefined}
            currentUserId={actions.userId}
            isNoteExpanded={actions.expandedNoteIds.has(String(entries[index].id))}
            onToggleNoteExpanded={actions.onToggleNoteExpanded}
            onCopyNote={actions.onCopyNote}
            onEditNote={actions.onEditNote}
            onNoteUpdated={actions.onNoteUpdated}
          />
        ))}
      </TimelineWindowPins.Provider>
    </div>
  );
}
