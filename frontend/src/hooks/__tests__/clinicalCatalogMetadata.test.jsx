import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TemplatePicker } from '@/features/clinical-notes/components/TemplatePicker';
import { useTemplateCatalog } from '@/features/clinical-notes/hooks/useTemplateCatalog';
import { json, page, template } from '@/features/clinical-notes/__tests__/fixtures';
import { MedicationStockPicker } from '@/features/pharmacy/components/MedicationStockPicker';
import { catalogFixture } from '@/tests/staticCatalogFixture';
import { labKeys, useLabTests } from '../useLabQueries';

let fixture;
let fetchCatalog;
beforeEach(() => {
  fixture = catalogFixture();
  fetchCatalog = vi.fn();
  vi.stubGlobal('fetch', fetchCatalog);
});
afterEach(() => {
  cleanup();
  fixture.reset();
});

async function expectGeometry(catalog, pageSize, rows) {
  await waitFor(() => expect(fixture.records.size).toBe(1));
  const [record] = fixture.records.values();
  expect(record.key).toBe(`catalog:v1:${catalog}:${pageSize}`);
  expect(record.value).toEqual({ nonPhi: true, metadata: { pageSize, rows } });
  expect(JSON.stringify(record)).not.toMatch(/Synthetic|opaque-next|[a-f0-9]{8}-[a-f0-9]{4}-/i);
}

function holdNextPage() {
  let finish;
  fetchCatalog.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  return response => act(async () => { finish(response); });
}

it('hydrates only test table dimensions while the live, abortable read is pending', async () => {
  const firstPage = { page: 1, page_size: 24 };
  const { wrapper } = fixture;
  fetchCatalog.mockResolvedValueOnce(page([{ id: template.id, name: 'Synthetic assay' }], 'opaque-next'));
  const first = renderHook(() => useLabTests(firstPage), { wrapper });
  await expectGeometry('tests', 24, 1);
  first.unmount();

  holdNextPage();
  const reload = renderHook(() => useLabTests(firstPage), { wrapper });
  await waitFor(() => expect(reload.result.current.catalogMetadata).toEqual({ pageSize: 24, rows: 1 }));
  expect(reload.result.current.data).toBeUndefined();
  expect(reload.result.current.isLoading).toBe(true);
  expect(fetchCatalog).toHaveBeenCalledTimes(2);
  const signal = fetchCatalog.mock.calls[1][1].signal;
  expect(signal.aborted).toBe(false);
  reload.unmount();
  expect(signal.aborted).toBe(true);
});

it('clears previously confirmed tests and geometry on a denied refresh', async () => {
  const { wrapper, records } = fixture;
  fetchCatalog.mockResolvedValueOnce(page([{ id: template.id, name: 'Synthetic assay' }]));
  const finish = holdNextPage();
  const { result } = renderHook(() => useLabTests({ page: 1, page_size: 24 }), { wrapper });
  await expectGeometry('tests', 24, 1);
  expect(result.current.data.results).toHaveLength(1);
  act(() => { void result.current.refetch(); });
  await waitFor(() => expect(result.current.isFetching).toBe(true));
  await finish(json({ error: { code: 'forbidden' } }, 403));
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  expect(result.current.catalogMetadata).toBeNull();
  await waitFor(() => expect(records.size).toBe(0));
});

it.each([
  { page: 1, page_size: 24, search: 'Synthetic search' },
  { page: 1, page_size: 24, is_active: true },
  { page: 2, page_size: 24 },
  { page_size: 1 },
  { page_size: 500 },
])('excludes filtered, summary and order-entry lab reads from disk', async (filters) => {
  const { wrapper, adapter } = fixture;
  fetchCatalog.mockResolvedValueOnce(page([]));
  const { result } = renderHook(() => useLabTests(filters), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(adapter.getRecord).not.toHaveBeenCalled();
  expect(adapter.putRecord).not.toHaveBeenCalled();
  expect(JSON.stringify([labKeys.testsList(filters), labKeys.panelsList(filters)])).not.toContain('Synthetic search');
});

it('keeps template titles, owners and revisions live and withdraws placeholders on denial', async () => {
  const { wrapper } = fixture;
  const onDenied = vi.fn();
  const picker = <TemplatePicker scope="synthetic-scope" onDenied={onDenied} onSelect={vi.fn()} />;
  fetchCatalog.mockResolvedValueOnce(page([{ ...template, visibility: 'private' }], 'opaque-next'));
  const first = render(picker, { wrapper });
  await expectGeometry('templates', 15, 1);
  first.unmount();

  const finish = holdNextPage();
  const reload = render(picker, { wrapper });
  const placeholders = () => reload.container.querySelectorAll('[aria-hidden="true"] [data-slot="skeleton"]');
  await waitFor(() => expect(placeholders()).toHaveLength(1));
  expect(screen.queryByText(template.title)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Next templates' })).toBeNull();
  await finish(json({ error: { code: 'forbidden' } }, 403));
  await waitFor(() => expect(onDenied).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(placeholders()).toHaveLength(0));
  expect(screen.queryByText(template.title)).toBeNull();
});

it('waits for a private 304 before displaying the transport’s in-memory template rows', async () => {
  const { wrapper } = fixture;
  const headers = { etag: 'W/"0123456789abcdef"', 'cache-control': 'private, no-cache' };
  const firstPage = page([template]);
  for (const [field, value] of Object.entries(headers)) firstPage.headers.set(field, value);
  fetchCatalog.mockResolvedValueOnce(firstPage);
  const picker = <TemplatePicker scope="synthetic-scope" onSelect={vi.fn()} />;
  const first = render(picker, { wrapper });
  await expectGeometry('templates', 15, 1);
  first.unmount();

  const finish = holdNextPage();
  render(picker, { wrapper });
  await waitFor(() => expect(fetchCatalog).toHaveBeenCalledTimes(2));
  expect(new Headers(fetchCatalog.mock.calls[1][1].headers).get('If-None-Match')).toBe(headers.etag);
  expect(screen.queryByText(template.title)).toBeNull();
  await finish(new Response(null, { status: 304, headers }));
  expect(await screen.findByRole('button', { name: /Synthetic history template/ })).toBeEnabled();
});

it('uses distinct template management geometry and skips every filtered page', async () => {
  const { wrapper, adapter } = fixture;
  const params = { activity: 'active', limit: 25 };
  fetchCatalog.mockImplementation(async () => page([template]));
  const { result, rerender } = renderHook(
    patch => useTemplateCatalog({ scope: 'synthetic-scope', params: { ...params, ...patch }, search: '' }),
    { wrapper, initialProps: {} },
  );
  await expectGeometry('templates', 25, 1);
  adapter.getRecord.mockClear();
  adapter.putRecord.mockClear();
  for (const patch of [{ search: 'Synthetic search' }, { cursor: 'opaque-next' }, { note_type: 'doctor_note' }, { activity: 'all' }]) {
    rerender(patch);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  }
  expect(adapter.getRecord).not.toHaveBeenCalled();
  expect(adapter.putRecord).not.toHaveBeenCalled();
});

it('reserves formulary space without offering any stock item until a live response arrives', async () => {
  const { wrapper } = fixture;
  const onSelect = vi.fn();
  const earlier = { id: template.id, name: 'Synthetic old product', code: 'OLD', unit: 'tablet', controlled: true };
  const current = { id: template.current_revision_id, name: 'Synthetic new product', code: 'NEW', unit: 'vial' };
  function open() {
    const view = render(<MedicationStockPicker onSelect={onSelect} />, { wrapper });
    fireEvent.click(screen.getByRole('button', { name: 'Choose facility medication' }));
    return view;
  }
  fetchCatalog.mockResolvedValueOnce(page([earlier], 'opaque-next'));
  const first = open();
  await expectGeometry('formulary', 25, 1);
  first.unmount();

  const finish = holdNextPage();
  const reload = open();
  await waitFor(() => expect(reload.container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(1));
  expect(screen.queryByRole('list')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Load more medication choices' })).toBeNull();
  expect(onSelect).not.toHaveBeenCalled();
  await finish(page([current]));
  fireEvent.click(await screen.findByRole('button', { name: /Synthetic new product/ }));
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(current);
});

it('aborts an outstanding formulary read on search and excludes the typed result from disk', async () => {
  const { wrapper, adapter } = fixture;
  holdNextPage();
  fetchCatalog.mockResolvedValueOnce(page([]));
  render(<MedicationStockPicker onSelect={vi.fn()} />, { wrapper });
  fireEvent.click(screen.getByRole('button', { name: 'Choose facility medication' }));
  await waitFor(() => expect(adapter.getRecord).toHaveBeenCalledTimes(1));
  const signal = fetchCatalog.mock.calls[0][1].signal;
  adapter.getRecord.mockClear();
  fireEvent.change(screen.getByLabelText('Search facility medication catalog'), { target: { value: 'Synthetic search' } });
  await screen.findByText(/No matching facility medications/);
  expect(signal.aborted).toBe(true);
  expect(adapter.getRecord).not.toHaveBeenCalled();
  expect(adapter.putRecord).not.toHaveBeenCalled();
});
