import { createContext, useCallback, useState } from 'react';

// Virtualized timelines can retain only the rows with open references.
export const TimelineWindowPins = createContext(null);

// A repeated request restores the same window without remounting its content.
export function useTimelineWindow() {
  const [request, setRequest] = useState(null);
  const setOpen = useCallback(value => setRequest(value ? {} : null), []);
  return { open: Boolean(request), setOpen, focusKey: request };
}
