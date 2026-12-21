import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChronicleVitalsStrip } from '../ChronicleVitalsStrip';
import { vitalSnapshot } from '../vitalSnapshot';

const reading = (entry_type, value, unit, round = 3) => ({
  id: `${entry_type}-${round}`, observation_round_id: `round-${round}`, patient_id: 'demo',
  encounter_id: 'current', visit_id: null, entry_type, unit, value,
  measured_at: `2026-01-01T0${round}:00:00Z`,
});
const pulse = reading('pulse', '80', 'bpm');
const previous = reading('pulse', '75', 'bpm', 2);
afterEach(cleanup);

it('displays the latest measurement, plots both pressure components and exposes the exact history', async () => {
  const record = vi.fn();
  const { container } = render(<ChronicleVitalsStrip entries={[pulse, reading('blood_pressure', '122/78', 'mmHg'),
    previous, reading('blood_pressure', '124/76', 'mmHg', 2), reading('pulse', '74', 'bpm', 1)]} onRecord={record} />);
  expect(container.querySelectorAll('polyline')).toHaveLength(3);
  expect(screen.getByText('-2/+2')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Record vitals' }));
  expect(record).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: /HR 80 bpm, change \+5/ }));
  expect(await screen.findByRole('dialog', { name: 'HR readings' })).toHaveTextContent('75');
});

it('omits trends for a single reading or an ambiguous comparison', () => {
  for (const patch of [{ unit: 'other' }, { encounter_id: 'other' }, { visit_id: 'other' }, { patient_id: 'other' },
    { value: '<60' }, { measured_at: pulse.measured_at }, { measured_at: 'unknown' }]) {
    const snapshot = vitalSnapshot([pulse, { ...previous, ...patch }, reading('pulse', '74', 'bpm', 1)]);
    expect(snapshot[0].history.length).toBeLessThan(2);
  }
  render(<ChronicleVitalsStrip entries={[pulse]} />);
  expect(screen.queryByRole('button')).toBeNull();
});

it('keeps zero scores, pairs flow with its device and derives BMI only within one round', () => {
  const rows = [pulse, reading('oxygen_saturation','97','%'), reading('oxygen_support','Nasal cannula',null),
    reading('oxygen_flow','2','L/min'), reading('weight','72','kg'), reading('height','180','cm'),
    reading('pain_score','0','/10'), reading('news2','0',null), reading('blood_glucose','5.3','mmol/L')];
  const snapshot = vitalSnapshot(rows, 'current');
  expect(snapshot.map(v => v.value)).toEqual(['80','97','Nasal cannula · 2\u00a0L/min','0','0','5.3','72','180','22.2']);
  const mismatched = rows.map(row => ['oxygen_flow','height','news2'].includes(row.entry_type)
    ? { ...row, observation_round_id: 'another' } : row);
  const partial = vitalSnapshot(mismatched, 'current');
  expect(partial.find(v => v.name === 'O₂ support').value).toBe('Nasal cannula');
  expect(partial.some(v => v.name === 'BMI' || v.name.startsWith('NEWS'))).toBe(false);
  expect(vitalSnapshot(rows, 'other').map(v => v.name)).toEqual(['HR', 'SpO2']);
});

it('normalizes temperature units, formats 24-hour timestamps and dampens clinically flat sparklines', async () => {
  const today = new Date();
  today.setHours(17, 58, 0, 0);
  const earlier = new Date(today.getTime() - 3600_000);
  const flatTemp = [
    { ...reading('temperature', '36.9', 'C', 3), measured_at: today.toISOString() },
    { ...reading('temperature', '37.0', 'C', 2), measured_at: earlier.toISOString() },
    { ...reading('oxygen_saturation', '96', '%', 3), measured_at: today.toISOString() },
  ];
  const { container } = render(<ChronicleVitalsStrip entries={flatTemp} />);

  expect(screen.getByText('°C')).toBeVisible();
  expect(screen.getByText('Today, 17:58')).toBeVisible();
  expect(screen.queryByText(/AM|PM/)).toBeNull();

  // A 0.1 °C shift should stay nearly flat (< 2px) instead of spanning the full 18px plot height.
  const ys = container.querySelector('polyline').getAttribute('points')
    .split(' ').map(pair => Number(pair.split(',')[1]));
  expect(Math.abs(ys[1] - ys[0])).toBeLessThan(2);

  fireEvent.click(screen.getByRole('button', { name: /Temp 36\.9 °C, change -0\.1/ }));
  const popover = await screen.findByRole('dialog', { name: 'Temp readings' });
  expect(popover).toHaveTextContent('Temp · °C');
  expect(popover).not.toHaveTextContent(/AM|PM/);
});
