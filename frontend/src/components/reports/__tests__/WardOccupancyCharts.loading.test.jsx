import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { OccupancyTrendsPanel } from '@/components/reports/WardOccupancyCharts';

const loadRenderer = vi.hoisted(() => vi.fn());
vi.mock('@/shared/hooks/useNetworkProfile', () => ({ useNetworkProfile: () => 'poor' }));
vi.mock('@/shared/components/charts/HmsEChart', () => {
  loadRenderer();
  throw new Error('Synthetic chart download failure');
});

afterEach(() => vi.useRealTimers());

it('avoids loading abandoned charts and keeps ward data on a renderer download failure', async () => {
  vi.useFakeTimers();
  const data = [{ ward: 'Synthetic ward', occupied_beds_count: 3, total_beds: 5, occupancy_rate: 60 }];
  const panel = <OccupancyTrendsPanel selectedWard="all" utilizationData={data} />;
  render(panel).unmount();
  act(() => vi.advanceTimersByTime(1_000));
  expect(loadRenderer).not.toHaveBeenCalled();

  render(panel);
  expect(screen.getByText('Synthetic ward')).toBeVisible();
  expect(loadRenderer).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(600));
  vi.useRealTimers();

  expect(await screen.findByText('Chart unavailable.')).toBeVisible();
  expect(loadRenderer).toHaveBeenCalledOnce();
  expect(screen.getByText('Synthetic ward')).toBeVisible();
});
