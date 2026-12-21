import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { frequency, frequencies } from './monitoring';

export default function MonitoringPlan({ chart, choices, run, busy, context, onCancel }) {
  const [code, setCode] = useState('');
  const [minutes, setMinutes] = useState(chart?.interval_minutes ?? '');
  const [pending, setPending] = useState(null);
  const selected = choices?.find(item => item.id === code);
  const locked = busy || Boolean(pending);
  async function save(event) {
    event.preventDefault();
    if (busy || minutes === '' || (!chart && !selected && !pending)) return;
    const input = pending || {
      client_request_id: crypto.randomUUID(), interval_minutes: Number(minutes),
      ...(chart ? { expected_version: chart.version, status: 'active' }
        : { template_id: selected.id, template_version: 1, ...context }),
    };
    setPending(input);
    const result = await run(chart ? 'change' : 'assign', input);
    if (result !== 'unconfirmed') setPending(null);
    if (result === 'saved') onCancel();
  }
  return <form className="grid gap-3 border-y py-3" onSubmit={save}>
    <h3 className="font-semibold">{chart ? 'Change frequency' : 'Start monitoring'}</h3>
    {!chart && <label className="grid gap-1 text-sm">Chart
      <select required className="h-10 w-full min-w-0 rounded-md border border-input bg-background px-2" disabled={locked} value={code} onChange={e => setCode(e.target.value)}>
        <option value="">Choose a chart</option>
        {[true, false].map(preferred => {
          const group = choices.filter(row => row.preferred === preferred);
          return group.length ? <optgroup key={String(preferred)} label={preferred ? 'Common on this ward' : 'Available charts'}>{group.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</optgroup> : null;
        })}
      </select>
    </label>}
    {selected?.types && <p className="text-sm text-muted-foreground">Uses existing {selected.code === 6 ? 'fluid balance records' : 'Chronicle observations'} for this care period.</p>}
    <label className="grid gap-1 text-sm">Frequency
      <select required className="h-10 rounded-md border border-input bg-background px-2" disabled={locked} value={minutes} onChange={e => setMinutes(e.target.value)}>
        <option value="">Choose frequency</option>
        {frequencies.map(n => <option key={n} value={n}>{frequency(n)}</option>)}
      </select>
    </label>
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={busy || (!pending && ((!chart && !selected) || minutes === '' || Number(minutes) === chart?.interval_minutes))}>
        {pending ? 'Retry unchanged request' : chart ? 'Save frequency' : 'Start monitoring'}
      </Button>
      {!pending && <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>}
    </div>
  </form>;
}
