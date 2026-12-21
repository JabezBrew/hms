import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import ChronicleTimelineEntries from '../ChronicleTimelineEntries';
import { ChronicleClinicalPermissionsContext } from '../clinicalPermissions';

const rows = Array.from({ length: 120 }, (_, index) => ({
  type: 'vitals',
  id: `synthetic-${index}`,
  timestamp: '2026-12-15T10:00:00Z',
  data: { entry_type: 'weight', value: String(index), unit: 'lb', notes: 'Test note' },
}));
const originalRuntime = window.__HMS_RUNTIME_CONFIG__;
const originalObserver = window.ResizeObserver;

function feed(length, options = {}, fullClinical = true) {
  return (
    <ChronicleClinicalPermissionsContext.Provider value={{ can_view_full_clinical: fullClinical }}>
      <ChronicleTimelineEntries
        filteredEntries={rows.slice(0, length)}
        expandedNoteIds={new Set()}
        timelineState={{ hasNextPage: true }}
        {...options}
      />
    </ChronicleClinicalPermissionsContext.Provider>
  );
}

beforeEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  vi.stubGlobal('innerHeight', 720);
  vi.stubGlobal('scrollY', 0);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = originalRuntime;
  window.ResizeObserver = originalObserver;
});

function scrollToRow(index) {
  vi.stubGlobal('scrollY', 120 * index);
  fireEvent.scroll(window);
}

it('windows only long histories and keeps a focused action mounted across pagination and scrolling', () => {
  const onFetchNextPage = vi.fn();
  const view = render(feed(40, { onFetchNextPage }));
  expect(view.container.querySelectorAll('article')).toHaveLength(40);
  const card = view.container.querySelector('article[data-index="34"]');
  const trigger = within(card).getByRole('button', { name: 'View details' });
  act(() => trigger.focus());
  view.rerender(feed(120, { onFetchNextPage }));
  expect(view.container.querySelectorAll('article').length).toBeLessThan(20);
  expect(trigger).toHaveFocus();
  scrollToRow(90);
  const nextCard = view.container.querySelector('article[data-index="90"]');
  expect(nextCard).toHaveAttribute('aria-posinset', '91');
  expect(nextCard).toHaveAttribute('aria-setsize', '120');
  expect(view.container.querySelector('article[data-index="1"]')).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  expect(onFetchNextPage).toHaveBeenCalledWith({ cancelRefetch: false });
});

it('retains expanded notes during scrolling and drops content on a permission change', async () => {
  const note = {
    id: 'synthetic-note',
    type: 'progress_note',
    timestamp: rows[0].timestamp,
    title: 'Synthetic note title',
    data: { assessment: 'Synthetic narrative' },
  };
  const props = {
    expandedNoteIds: new Set([note.id]),
    filteredEntries: [note, ...rows],
  };
  const view = render(feed(120, props));
  await screen.findByText('Synthetic narrative');
  scrollToRow(90);
  expect(screen.getByText('Synthetic narrative')).toBeInTheDocument();
  view.rerender(feed(120, props, false));
  expect(screen.queryByText('Synthetic narrative')).not.toBeInTheDocument();
  expect(screen.getByText('Synthetic note title')).toBeInTheDocument();
  expect(screen.queryByText(/Full clinical access is required/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Collapse note' })).not.toBeInTheDocument();
});

it('prints every loaded item then restores a bounded list', () => {
  const view = render(feed(60));
  const articles = () => view.container.querySelectorAll('article');
  expect(articles().length).toBeLessThan(20);
  fireEvent(window, new Event('beforeprint'));
  expect(articles()).toHaveLength(60);
  fireEvent(window, new Event('afterprint'));
  expect(articles().length).toBeLessThan(20);
});

it('positions the next entry below a card taller than the estimate', () => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function () {
    return this.dataset.index === '0' ? 345 : 120;
  });
  const view = render(feed(41));
  expect(view.container.querySelector('article[data-index="1"]')).toHaveStyle({ transform: 'translateY(345px)' });
});

it('keeps the complete history accessible if the browser cannot observe height changes', () => {
  window.ResizeObserver = undefined;
  const view = render(feed(41));
  expect(view.container.querySelectorAll('article')).toHaveLength(41);
});
