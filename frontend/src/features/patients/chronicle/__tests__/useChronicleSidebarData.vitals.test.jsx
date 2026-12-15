import { renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { useChronicleSidebarData } from '../useChronicleSidebarData';

afterEach(() => vi.unstubAllGlobals());

it('uses the latest Rust startup observation of each type with its recorded unit and time', () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  const temperature = {
    id: 'synthetic-temperature', patient_id: 'synthetic-patient',
    entry_type: 'temperature', value: '100.4', unit: '°F', measured_at: '2026-12-10T09:30:00Z',
  };
  const pulse = {
    id: 'synthetic-pulse', patient_id: 'synthetic-patient',
    entry_type: 'pulse', value: '73', unit: null, measured_at: '2026-12-10T08:00:00Z',
  };
  const staleTemperature = { ...temperature, id: 'synthetic-older', value: '99', measured_at: '2026-12-10T07:00:00Z' };
  const { result, rerender } = renderHook(useChronicleSidebarData, {
    initialProps: { chronicleContext: {
      latest_vitals: temperature,
      summaries: { vitals: [temperature, pulse, staleTemperature] },
    } },
  });

  expect(result.current.recentVitals).toEqual([
    { id: temperature.id, name: 'Temp', value: '100.4', unit: '°F', timestamp: temperature.measured_at },
    { id: pulse.id, name: 'HR', value: '73', unit: null, timestamp: pulse.measured_at },
  ]);

  rerender({ chronicleContext: undefined });
  expect(result.current.recentVitals).toEqual([]);
});

it('uses the single typed latest Rust observation when the summary slice is missing', () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  const latest = {
    id: 'synthetic-weight', entry_type: 'weight', value: '50', unit: 'kg', measured_at: '2026-12-10T09:30:00Z',
  };
  const { result, rerender } = renderHook(useChronicleSidebarData, {
    initialProps: { chronicleContext: { latest_vitals: latest } },
  });
  expect(result.current.recentVitals).toEqual([
    { id: latest.id, name: 'Weight', value: '50', unit: 'kg', timestamp: latest.measured_at },
  ]);

  rerender({ chronicleContext: { latest_vitals: latest, summaries: { vitals: [] } } });
  expect(result.current.recentVitals).toEqual([]);
});

it('preserves the legacy grouped vitals, units, and display flags', () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'legacy' });
  const latest = { id: 'synthetic-vitals', temperature: 39, heart_rate: 73, recorded_at: '2026-12-10T09:30:00Z' };
  const { result } = renderHook(useChronicleSidebarData, {
    initialProps: { chronicleContext: { latest_vitals: latest } },
  });
  expect(result.current.recentVitals).toEqual([
    { id: 'Temp-synthetic-vitals', name: 'Temp', value: 39, unit: '°C', timestamp: latest.recorded_at, is_abnormal: true, abnormal_direction: 'high' },
    { id: 'HR-synthetic-vitals', name: 'HR', value: 73, unit: 'bpm', timestamp: latest.recorded_at, is_abnormal: false, abnormal_direction: null },
  ]);
});

it('uses actual release times for verified and corrected rows and never reuses a pending timestamp for a release', () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  const entered = '2026-12-10T11:30:00Z';
  const released = '2026-12-10T14:00:00Z';
  const lab = { test_name: 'Synthetic lab', value: '12', unit: 'mg/L', timestamp: entered, entered_at: entered };
  const chronicleContext = { lab_results: [
    { ...lab, status: 'verified', verified_at: released },
    { ...lab, status: 'corrected', verified_at: released },
    { ...lab, status: 'verified', verified_at: null },
    { ...lab, status: 'entered', verified_at: null },
  ] };
  const { result } = renderHook(() => useChronicleSidebarData({ chronicleContext }));
  expect(result.current.labResults.map(row => row.timestamp)).toEqual([released, released, null, entered]);
});
