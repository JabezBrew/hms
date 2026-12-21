import { act, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AdmissionsPanel,
  LengthOfStayPanel,
  OccupancyTrendsPanel,
  UtilizationPanel,
} from '@/components/reports/WardOccupancyCharts';

const chartMock = vi.hoisted(() => ({
  profile: 'fast',
  instances: [],
}));

vi.mock('@/shared/hooks/useNetworkProfile', () => ({ useNetworkProfile: () => chartMock.profile }));

vi.mock('@/shared/components/charts/HmsEChart', () => ({
  HmsEChart: (props) => {
    chartMock.instances.push(props);
    return <img alt={props.ariaLabel} />;
  },
}));

const chartTheme = {
  axis: '#78716c',
  background: 'transparent',
  border: '#e7e5e4',
  card: '#ffffff',
  foreground: '#292524',
  grid: '#e7e5e4',
  muted: '#78716c',
  palette: ['#d97706', '#0f766e', '#be123c', '#0369a1', '#7c3aed', '#15803d'],
};

const utilizationData = [
  {
    avg_los: 4.5,
    bed_days: 90,
    occupied_beds_count: 15,
    occupancy_rate: 75,
    total_beds: 20,
    turnover_rate: 2.5,
    ward: 'Medical Ward',
  },
  {
    occupied_beds_count: 7,
    occupancy_rate: 35,
    total_beds: 20,
    turnover_rate: 1.1,
    ward: 'Surgical Ward',
  },
];

const admissionsByWard = [
  {
    admissions: 12,
    discharges: 8,
    transfers: 2,
    ward: 'Medical Ward',
  },
];

const lengthOfStayData = [
  {
    count: 4,
    percentage: 40,
    range: '0-2 days',
  },
];

const occupancyData = [
  {
    'Medical Ward': 76,
    Overall: 68,
    date: '2026-06-04',
  },
];

afterEach(() => {
  vi.useRealTimers();
  chartMock.profile = 'fast';
  chartMock.instances = [];
});

function resolveOption(instance) {
  return instance.option(chartTheme);
}

describe('WardOccupancyCharts', () => {
  it('separates current beds from period rates and distinguishes small positive rates from zero', async () => {
    const meta = { occupancy_basis: 'known_placement_intervals', placement_attribution: 'partial' };
    const rows = [
      { ward: 'Active ward', total_beds: 30, occupied_beds_count: 22, occupancy_rate: 0.043, bed_days: 0.4 },
      { ward: 'Empty ward', total_beds: 10, occupied_beds_count: 0, occupancy_rate: 0 },
    ];
    render(<UtilizationPanel analyticsMeta={meta} utilizationData={rows} />);
    expect(screen.getByText(/Placement history is partial/)).toBeVisible();
    expect(screen.getByText('Period occupancy')).toBeVisible();
    expect(screen.getByText('Occupied beds now')).toBeVisible();
    const active = screen.getByText('Active ward').closest('tr');
    expect(within(active).getByText('<0.1%')).toBeVisible();
    expect(within(active).getByText('22')).toBeVisible();
    expect(within(screen.getByText('Empty ward').closest('tr')).getByText('0%')).toBeVisible();
    await screen.findByRole('img', { name: 'Occupancy by ward chart' });
    const option = resolveOption(chartMock.instances[0]);
    expect(option.series[0].data[0].value).toBe(0.043);
    const html = option.tooltip.formatter({ data: option.series[0].data[0] });
    expect(html).toContain('&lt;0.1%');
    expect(html).toContain('Beds occupied now: 22 / 30');
  });

  it('retains period labeling if no daily series is available', () => {
    render(<OccupancyTrendsPanel analyticsMeta={{ occupancy_basis: 'known_placement_intervals' }}
      utilizationData={utilizationData} selectedWard="all" />);
    expect(screen.getByText('Average period occupancy')).toBeVisible();
    expect(screen.getByText('No daily points')).toBeVisible();
    expect(screen.queryByText(/Current Occupancy Snapshot/i)).toBeNull();
  });

  it('keeps unknown ward counts and LOS as chart gaps and never derives a net change from them', async () => {
    render(<LengthOfStayPanel analyticsMeta={{ mode: 'rust_v2_aggregates' }} lengthOfStayData={[{ range: 'Unknown', count: null, percentage: null }]} />);
    render(<AdmissionsPanel admissionsByWard={[{ ward: 'Historical ward', admissions: null, discharges: 2, transfers: 0 }]} analyticsMeta={{ mode: 'rust_v2_aggregates', placement_attribution: 'partial', partial_metrics: ['admissions_by_ward.admissions'] }} wards={[{ name: 'Historical ward', total_beds: 10 }]} />);
    await screen.findByRole('img', { name: 'Length of stay distribution chart' });
    await screen.findByRole('img', { name: 'Admissions discharges and transfers by ward chart' });
    const los = resolveOption(chartMock.instances.find(value => value.ariaLabel === 'Length of stay distribution chart'));
    const admissions = resolveOption(chartMock.instances.find(value => value.ariaLabel === 'Admissions discharges and transfers by ward chart'));
    expect(los.series.map(value => value.data)).toEqual([[null], [null]]);
    expect(admissions.series.map(value => value.data)).toEqual([[null], [2], [0]]);
    const row = screen.getByText('Historical ward').closest('tr');
    expect(within(row).getAllByText('Not available')).toHaveLength(3);
    expect(within(row).queryByText('-2')).toBeNull();
  });

  it('keeps line-only trend charts on axis hover for time/category comparison', async () => {
    render(
      <OccupancyTrendsPanel
        analyticsMeta={{ mode: 'historical' }}
        occupancyData={occupancyData}
        utilizationData={utilizationData}
        wards={[{ id: 'ward-1', name: 'Medical Ward' }]}
        selectedWard="all"
      />,
    );

    await screen.findByRole('img');
    const option = resolveOption(chartMock.instances[0]);

    expect(option.series.every((series) => series.type === 'line')).toBe(true);
    expect(option.tooltip.trigger).toBe('axis');
  });

  it('uses direct item hover for ward snapshot bars and formats the active bar value', async () => {
    render(
      <OccupancyTrendsPanel
        analyticsMeta={{ mode: 'rust_v2_snapshot' }}
        utilizationData={utilizationData}
        wards={[]}
        selectedWard="all"
      />,
    );

    await screen.findByRole('img');
    const option = resolveOption(chartMock.instances[0]);
    const barData = option.series[0].data[0];

    expect(option.tooltip.trigger).toBe('item');
    expect(barData.value).toBe(75);
    expect(barData.emphasis.itemStyle.color).toBe(barData.itemStyle.color);
    expect(barData.emphasis.itemStyle.opacity).toBe(1);

    const directHoverHtml = option.tooltip.formatter({ data: barData });
    expect(directHoverHtml).toContain('Medical Ward');
    expect(directHoverHtml).toContain('75%');
    expect(directHoverHtml).toContain('15 / 20');

    const axisPayloadHtml = option.tooltip.formatter([{ data: barData }]);
    expect(axisPayloadHtml).toContain('Medical Ward');
    expect(axisPayloadHtml).toContain('75%');
  });

  it('uses direct item hover for snapshot metric bars and keeps the metric value available', async () => {
    render(
      <UtilizationPanel
        analyticsMeta={{ mode: 'rust_v2_snapshot' }}
        utilizationData={utilizationData}
      />,
    );

    await screen.findByRole('img', { name: 'Turnover rate by ward chart' });
    const turnoverChart = chartMock.instances.find(
      (instance) => instance.ariaLabel === 'Turnover rate by ward chart',
    );
    const option = resolveOption(turnoverChart);
    const barData = option.series[0].data[0];

    expect(option.tooltip.trigger).toBe('item');
    expect(barData.value).toBe(2.5);
    expect(barData.emphasis.itemStyle.color).toBe(barData.itemStyle.color);
    expect(barData.emphasis.itemStyle.opacity).toBe(1);

    const hoverHtml = option.tooltip.formatter({ data: barData });
    expect(hoverHtml).toContain('Medical Ward');
    expect(hoverHtml).toContain('Turnover Rate');
    expect(hoverHtml).toContain('2.5');
  });

  it('uses direct item hover for LOS distribution and admissions bar charts', async () => {
    render(
      <LengthOfStayPanel
        analyticsMeta={{ mode: 'rust_v2_snapshot' }}
        lengthOfStayData={lengthOfStayData}
        utilizationData={utilizationData}
      />,
    );
    render(
      <AdmissionsPanel
        admissionsByWard={admissionsByWard}
        analyticsMeta={{ mode: 'rust_v2_snapshot' }}
        wards={[{ name: 'Medical Ward', total_beds: 20 }]}
      />,
    );

    await screen.findByRole('img', { name: 'Length of stay distribution chart' });
    await screen.findByRole('img', { name: 'Admissions discharges and transfers by ward chart' });
    const losDistribution = chartMock.instances.find(
      (instance) => instance.ariaLabel === 'Length of stay distribution chart',
    );
    const admissionsChart = chartMock.instances.find(
      (instance) => instance.ariaLabel === 'Admissions discharges and transfers by ward chart',
    );

    const losOption = resolveOption(losDistribution);
    const admissionsOption = resolveOption(admissionsChart);

    expect(losOption.tooltip.trigger).toBe('item');
    expect(admissionsOption.tooltip.trigger).toBe('item');
    expect(losOption.series[0].emphasis.itemStyle.color).toBe(losOption.series[0].itemStyle.color);
    expect(admissionsOption.series[0].emphasis.itemStyle.color).toBe(admissionsOption.series[0].itemStyle.color);
    expect(losOption.tooltip.formatter({ color: '#123', seriesName: 'Patients', value: 4, name: '0-2 days' }))
      .toContain('4');
    expect(admissionsOption.tooltip.formatter({ color: '#123', seriesName: 'Admissions', value: 12, name: 'Medical Ward' }))
      .toContain('12');
  });

  it.each(['constrained', 'poor'])('makes figures available before graphs on a %s link', async (profile) => {
    vi.useFakeTimers();
    chartMock.profile = profile;
    const panel = () => <OccupancyTrendsPanel utilizationData={utilizationData} selectedWard="all" />;
    const view = render(panel());

    expect(screen.getByText('22')).toBeVisible();
    expect(screen.getByText('Medical Ward')).toBeVisible();
    expect(screen.queryByRole('img')).toBeNull();
    act(() => vi.advanceTimersByTime(599));
    expect(chartMock.instances).toHaveLength(0);
    act(() => vi.advanceTimersByTime(1));
    vi.useRealTimers();

    const chart = await screen.findByRole('img');
    chartMock.profile = 'offline';
    view.rerender(panel());
    expect(screen.getByRole('img')).toBe(chart);
  });

  it('pauses pending graphs offline and resumes after reconnection', async () => {
    vi.useFakeTimers();
    chartMock.profile = 'poor';
    const panel = () => <OccupancyTrendsPanel utilizationData={utilizationData} selectedWard="all" />;
    const view = render(panel());
    chartMock.profile = 'offline';
    view.rerender(panel());
    act(() => vi.advanceTimersByTime(1_000));
    expect(screen.getByText('Chart unavailable.')).toBeVisible();
    expect(screen.getByText('Medical Ward')).toBeVisible();
    expect(chartMock.instances).toHaveLength(0);

    chartMock.profile = 'fast';
    view.rerender(panel());
    act(() => vi.advanceTimersByTime(0));
    vi.useRealTimers();
    expect(await screen.findByRole('img')).toBeVisible();
  });
});
