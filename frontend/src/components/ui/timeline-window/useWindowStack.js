import { useCallback, useLayoutEffect, useRef, useState } from 'react';

// Each chart owns its own stack. Moving a window to the front must never
// reorder its DOM, remount clinical content or change any saved geometry.
const stacks = new WeakMap();

function raise(stack, item) {
  if (stack.at(-1) === item) return;
  stack.at(-1)?.activate(false);
  const index = stack.indexOf(item);
  if (index >= 0) stack.splice(index, 1);
  stack.push(item);
  item.activate(true);
}

export function useWindowStack(chart, panel) {
  const [active, activate] = useState(false);
  const current = useRef(null);
  useLayoutEffect(() => {
    const stack = stacks.get(chart) ?? [];
    stacks.set(chart, stack);
    const used = new Set(stack.map(item => item.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    panel.current.style.setProperty('--reader-slot', String(slot % 6));
    const item = { slot, activate };
    current.current = item;
    raise(stack, item);
    return () => {
      const index = stack.indexOf(item);
      stack.splice(index, 1);
      if (!stack.length) stacks.delete(chart);
      else if (index === stack.length) stack.at(-1).activate(true);
    };
  }, [chart, panel]);

  const bringToFront = useCallback(() => {
    raise(stacks.get(chart), current.current);
  }, [chart]);
  return { active, bringToFront };
}
