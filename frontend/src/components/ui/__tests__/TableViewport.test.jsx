import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../table';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('shows scroll controls only for overflow and updates them through resize and scroll', () => {
  const observe = vi.spyOn(ResizeObserver.prototype, 'observe');
  const disconnect = vi.spyOn(ResizeObserver.prototype, 'disconnect');
  const { unmount } = render(
    <Table stickyColumn={1} aria-label="Directory">
      <TableHeader><TableRow><TableHead>Item</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
      <TableBody><TableRow><TableCell>Example</TableCell><TableCell>Draft</TableCell></TableRow></TableBody>
    </Table>
  );
  const table = screen.getByRole('table', { name: 'Directory' });
  const viewport = table.parentElement;
  expect(viewport).toHaveAttribute('data-sticky-column', '1');
  expect(table).not.toHaveAttribute('stickyColumn');
  expect(observe).toHaveBeenCalledWith(table);
  expect(observe).toHaveBeenCalledWith(viewport);
  expect(screen.queryByText('Scroll columns')).not.toBeInTheDocument();

  const notifyResize = observe.mock.contexts[0].callback;
  const scrollBy = vi.fn();
  Object.defineProperties(viewport, {
    clientWidth: { value: 320 },
    scrollWidth: { value: 640, configurable: true },
    scrollBy: { value: scrollBy },
  });
  act(() => notifyResize());
  const earlier = screen.getByRole('button', { name: 'Scroll to earlier columns' });
  const later = screen.getByRole('button', { name: 'Scroll to later columns' });
  expect(earlier).toBeDisabled();
  expect(later).toBeEnabled();
  fireEvent.click(later);
  expect(scrollBy).toHaveBeenCalledWith({ left: 160 });

  fireEvent.scroll(viewport, { target: { scrollLeft: 160 } });
  expect(viewport).toHaveAttribute('data-overflow', 'both');
  expect(earlier).toBeEnabled();
  expect(later).toBeEnabled();
  fireEvent.scroll(viewport, { target: { scrollLeft: 319.8 } });
  expect(later).toBeDisabled();
  fireEvent.click(earlier);
  expect(scrollBy).toHaveBeenCalledWith({ left: -160 });

  Object.defineProperty(viewport, 'scrollWidth', { value: 320 });
  act(() => notifyResize());
  expect(screen.queryByText('Scroll columns')).not.toBeInTheDocument();
  unmount();
  expect(disconnect).toHaveBeenCalled();
});
