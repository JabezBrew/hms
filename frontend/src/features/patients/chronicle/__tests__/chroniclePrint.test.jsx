import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { useChronicleWorkspaceActions } from '../useChronicleWorkspaceActions';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
afterEach(() => vi.restoreAllMocks());

it('requires explicit search clearing and preserves the selected visit and type when printing', () => {
  const open = vi.spyOn(window, 'open').mockImplementation(() => null);
  const { result, rerender } = renderHook(searchInput => useChronicleWorkspaceActions({
    id: 'opaque',
    activeFilter: 'vitals',
    selectedEncounterId: 'active',
    searchInput,
    rustV2Mode: true,
  }), { initialProps: 'synthetic filter' });

  act(() => result.current.handlePrintSummary());
  expect(open).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith('Clear the timeline search before printing the summary.');

  rerender('');
  act(() => result.current.handlePrintSummary());
  expect(open).toHaveBeenCalledExactlyOnceWith(
    '/patients/opaque/chronicle/print?visit=active&type=vitals', '_blank', 'noopener,noreferrer',
  );
});
