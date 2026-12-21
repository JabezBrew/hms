import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import TimelineEntryList from '../TimelineEntryList';
import { ChronicleClinicalPermissionsContext } from '../clinicalPermissions';
import { timelineRows } from '../useChronicleTimelineViewModel';

afterEach(cleanup);

const at = '2026-12-15T08:00:00.123456Z';
const roundA = 'ce9b6976-35a6-412c-8597-938c64f50d2e';
const roundB = '0492de2f-28ff-4cc6-91bf-bceabea916da';
function reading(id, type, value, unit, { round = roundA, ...overrides } = {}) {
  return {
    type: 'vitals', id, occurred_at: at, encounter_id: 'current',
    title: type, content: value, data: { entry_type: type, value, unit, observation_round_id: round }, ...overrides,
  };
}
const bp = reading('bp', 'blood_pressure', '120/80', 'mmHg');
const pulse = reading('hr', 'pulse', '78', 'bpm');
const temperature = reading('temp', 'temperature', '98.6', '°F');
const oxygen = reading('sat', 'oxygen_saturation', '98', '%');
const respiratory = reading('rr', 'respiratory_rate', '18', '/min');
const pages = (...lists) => ({ pages: lists.map(results => ({ results })) });

it('renders one compact card and one complete detail view per observation round across cursor pages', async () => {
  const user = userEvent.setup();
  const later = { round: roundB, occurred_at: '2026-12-15T12:00:00Z' };
  const source = pages([
    reading('hr2', 'pulse', '81', 'bpm', later), reading('temp2', 'temperature', '37', '°C', later),
    oxygen, temperature,
  ], [temperature, bp, respiratory, pulse]);
  const entries = timelineRows(source, new Map([['current', 'Current visit']]));
  render(<ChronicleClinicalPermissionsContext.Provider value={{ can_view_full_clinical: true }}>
    <TimelineEntryList entries={entries} actions={{ expandedNoteIds: new Set() }} />
  </ChronicleClinicalPermissionsContext.Provider>);
  const cards = screen.getAllByRole('article');
  expect(cards).toHaveLength(2);
  expect(cards[0]).toHaveTextContent('81 bpm');
  expect(cards[0]).not.toHaveTextContent('120/80');
  expect(cards[1]).toHaveTextContent(/Current visit.*BP120\/80 mmHg.*HR78 bpm.*Temp98.6 °F.*SpO298 %.*RR18 \/min/);
  await user.click(within(cards[1]).getByRole('button', { name: 'View details' }));
  const detail = within(await screen.findByRole('dialog', { name: 'Vitals' }));
  for (const value of ['120/80 mmHg', '78 bpm', '98.6 °F', '98 %', '18 /min']) {
    expect(detail.getByText(value)).toBeVisible();
  }
  expect(detail.queryByText('81 bpm')).toBeNull();
  expect(source.pages[0].results[2]).toEqual(oxygen);
  expect(oxygen.data.entry_type).toBe('oxygen_saturation');
});

it('opens two vitals windows with independent positions and restores the requested round', async () => {
  const user = userEvent.setup();
  const later = { round: roundB, occurred_at: '2026-12-15T12:00:00Z' };
  const entries = timelineRows(pages([reading('hr2', 'pulse', '81', 'bpm', later),
    reading('temp2', 'temperature', '37', '°C', later), pulse, temperature]));
  render(<ChronicleClinicalPermissionsContext.Provider value={{ can_view_full_clinical: true }}>
    <TimelineEntryList entries={entries} actions={{ expandedNoteIds: new Set() }} />
  </ChronicleClinicalPermissionsContext.Provider>);
  const [first, second] = screen.getAllByRole('button', { name: 'View details' });
  await user.click(first);
  const one = await screen.findByRole('dialog', { name: 'Vitals' });
  await user.tab({ shift: true });
  await user.tab({ shift: true });
  expect(within(one).getByRole('button', { name: 'Move window' })).toHaveFocus();
  await user.keyboard('{ArrowRight}');
  await user.click(second);
  const two = screen.getAllByRole('dialog', { name: 'Vitals' })[1];
  expect(one.style.getPropertyValue('--reader-x')).toBe('12px');
  expect(two.style.getPropertyValue('--reader-x')).toBe('');
  expect(within(two).getByText('78 bpm')).toBeVisible();
  await user.click(within(one).getByRole('button', { name: 'Minimize window' }));
  await user.click(first);
  expect(within(one).getByText('81 bpm')).toBeVisible();
  expect(screen.getAllByRole('dialog')).toHaveLength(2);
  await user.keyboard('{Escape}');
  expect(first).toHaveFocus();
  expect(two).toBeVisible();
  await user.click(first);
  const reopened = screen.getAllByRole('dialog', { name: 'Vitals' })[1];
  expect(reopened.style.getPropertyValue('--reader-x')).toBe('12px');
  expect(two.style.getPropertyValue('--reader-x')).toBe('');
});

it('retains other timeline events in place and keeps partial earlier rounds independent', () => {
  const note = { type: 'doctor_note', id: 'note', occurred_at: at };
  const weight = reading('weight', 'weight', 0, 'kg');
  const result = timelineRows(pages([pulse, note, weight, { ...bp, encounter_id: 'previous' }]), null, true);
  expect(result.map(row => row.id)).toEqual(['hr', 'note', 'bp']);
  expect(result[0].data).toEqual({ pulse: '78 bpm', weight: '0 kg' });
  expect(result[2].data).toEqual(bp.data);
});

it.each([
  { data: { ...pulse.data, observation_round_id: roundB } },
  { patient_id: 'other' }, { visit_id: 'other' }, { author_id: 'other' },
  { data: { ...pulse.data, observation_round_id: null } },
])('keeps measurements from different or unconfirmed rounds separate (%#)', override => {
  expect(timelineRows(pages([bp, { ...pulse, ...override }]))).toHaveLength(2);
});

it('never guesses pairings for repeated measurements or rewrites an already grouped entry', () => {
  const repeat = { ...pulse, id: 'repeat' };
  const combined = { type: 'vitals', id: 'set', occurred_at: at, data: { heart_rate: 80, temperature: 37 } };
  const rows = [pulse, combined, bp, repeat];
  expect(timelineRows(pages(rows)).map(row => row.id)).toEqual(rows.map(row => row.id));
});

it('uses the round identity even when times differ, and keeps simultaneous rounds separate', () => {
  const a = { ...pulse, occurred_at: '2026-12-15T08:00:00.123455Z' };
  const b = reading('second-hr', 'pulse', '75', 'bpm', { round: roundB });
  const c = reading('second-temp', 'temperature', '37', '°C', { round: roundB });
  const rows = timelineRows(pages([bp, b, c, a]));
  expect(rows.map(row => row.observation_round_id)).toEqual([roundA, roundB]);
  expect(rows.map(row => row.data.pulse)).toEqual(['78 bpm', '75 bpm']);
});

it.each([undefined, null, '', 'invalid'])('never pairs historical readings by time alone (%#)', id => {
  const rows = [pulse, bp].map(row => ({ ...row, data: { ...row.data, observation_round_id: id } }));
  expect(timelineRows(pages(rows))).toHaveLength(2);
});
