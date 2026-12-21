import { act, renderHook, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { useBillingListParams } from './useBillingListParams';

function renderFilters(entry) {
  const navigation = vi.fn();
  let router;
  function Wrapper({ children }) {
    router = createMemoryRouter([{ path: '/', element: children }], { initialEntries: [entry] });
    router.subscribe(navigation);
    return <RouterProvider router={router} />;
  }
  const { result } = renderHook(() => useBillingListParams('invoices', { includePatient: true }), {
    wrapper: Wrapper,
  });
  return { result, router, navigation };
}

it('resets the page once while retaining patient selection and keeping both filters out of the URL', async () => {
  const { result, router, navigation } = renderFilters({
    pathname: '/', search: '?page=2&status=issued', state: { invoices: { patientId: 'fixture' } },
  });
  act(() => result.current[1]((prev) => {
    const next = new URLSearchParams(prev);
    next.set('page', '1');
    return next;
  }, { filters: { search: 'local-only' } }));
  await waitFor(() => expect(result.current[0].get('page')).toBe('1'));
  expect(navigation).toHaveBeenCalledTimes(1);
  expect(router.state.historyAction).toBe('REPLACE');
  expect(router.state.location.search).toBe('?page=1&status=issued');
  expect(result.current[2]).toEqual({ patientId: 'fixture', search: 'local-only' });

  act(() => result.current[1]({ page: '2' }));
  await waitFor(() => expect(result.current[0].get('page')).toBe('2'));
  expect(router.state.location.state.invoices).toEqual({ patientId: 'fixture', search: 'local-only' });
  act(() => result.current[1]({}, { filters: { search: '', patientId: '' } }));
  await waitFor(() => expect(result.current[2]).toEqual({ patientId: '', search: '' }));
  expect(router.state.location.search).toBe('');
});

it('replaces a legacy private query in one navigation, retaining the fragment and unrelated filters', async () => {
  const { router, navigation } = renderFilters('/?search=local-only&patient=fixture&status=issued#list');
  await waitFor(() => expect(router.state.location.search).toBe('?status=issued'));
  expect(navigation).toHaveBeenCalledTimes(1);
  expect(router.state.location.hash).toBe('#list');
  expect(router.state.historyAction).toBe('REPLACE');
  expect(router.state.location.state.invoices).toEqual({ patientId: 'fixture', search: 'local-only' });
});
