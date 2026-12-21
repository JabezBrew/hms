import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const vitals = [
  ['temperature', 'Temperature', 'C', 'any', 30, 45],
  ['pulse', 'Pulse', 'bpm', 1, 20, 250],
  ['respiratory_rate', 'Respiratory rate', '/min', 1, 1],
  ['oxygen_saturation', 'SpO₂', '%', 1, 50, 100],
];
const devices = ['Room air', 'Nasal cannula', 'Face mask', 'Non-rebreather mask', 'High-flow nasal cannula', 'Supplemental oxygen'];

// Use the existing admission workflow whenever available. A visit without
// ward entry can still document an authorised clinical observation round.
export default function ClinicalRound({ item, busy, run, encounterId, visitId, onSaved }) {
  const [input, setInput] = useState({});
  const [unknown, setUnknown] = useState(false);
  const oxygen = item.code === 4;
  const fields = oxygen ? vitals.filter(([type]) => type === 'oxygen_saturation') : vitals;
  const readings = fields.filter(([type]) => input[type]).map(([type, , unit]) => ({
    entry_type: type, value: input[type], unit,
  }));
  const paired = Boolean(input.sys) === Boolean(input.dia);
  if (paired && input.sys) readings.push({ entry_type: 'blood_pressure', value: input.sys + '/' + input.dia, unit: 'mmHg' });
  const flow = input.device && input.device !== 'Room air';
  if (input.device) readings.push({ entry_type: 'oxygen_support', value: input.device, unit: null });
  if (flow && input.flow) readings.push({ entry_type: 'oxygen_flow', value: input.flow, unit: 'L/min' });
  const validFlow = !input.flow || (Number(input.flow) > 0 && /^\d*\.?\d+$/.test(input.flow));
  const ready = paired && validFlow && readings.length > 0 && !busy && !unknown && encounterId;
  async function submit(event) {
    event.preventDefault();
    if (!ready) return;
    const result = await run('round', {
      encounter_id: encounterId, visit_id: visitId || undefined, measured_at: new Date().toISOString(), readings,
    });
    if (result === 'saved') onSaved();
    if (result === 'unconfirmed') setUnknown(true);
  }
  function field(type, label, unit, step, min, max) {
    return <label key={type} className="grid gap-1 text-sm">{label} ({unit === 'C' ? '°C' : unit})
      <Input type="number" step={step} min={min} max={max} value={input[type] ?? ''}
        onChange={event => setInput({ ...input, [type]: event.target.value })} />
    </label>;
  }
  return <form onSubmit={submit}>
    <fieldset disabled={busy || unknown} className="grid gap-3">
      <legend className="mb-2 text-sm font-medium">{item.title} · now</legend>
      <div className="grid grid-cols-2 gap-2">
        {fields.map(args => field(...args))}
        {!oxygen && field('sys', 'Systolic', 'mmHg', 1, 1)}
        {!oxygen && field('dia', 'Diastolic', 'mmHg', 1, 1)}
        {flow && field('flow', 'Oxygen flow', 'L/min', 'any', 0)}
      </div>
      {!paired && <p className="text-sm">Enter both blood pressure values.</p>}
      {oxygen && <label className="grid gap-1 text-sm">Oxygen support
        <select className="h-10 rounded-md border border-input bg-background px-2" value={input.device ?? ''}
          onChange={event => setInput({ ...input, device: event.target.value, flow: '' })}>
          <option value="">Choose support</option>
          {devices.map(device => <option key={device}>{device}</option>)}
        </select>
      </label>}
      <Button type="submit" className="justify-self-start" disabled={!ready}>Save observation</Button>
    </fieldset>
    {unknown && <p role="alert">Save unconfirmed. Check the Chronicle before recording this round again.</p>}
  </form>;
}
