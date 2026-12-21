import { useState } from 'react';
import ClinicalRound from './ClinicalRound';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SCALAR_VITAL_LABELS, formatVitalUnit } from '@/features/patients/chronicle/scalarVitals';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';

export function TrendLine({ entries }) {
  const first = entries.find(row => row.entry_type === 'pulse')
    ?? entries.find(row => row.entry_type === 'oxygen_saturation')
    ?? entries[0];
  if (!first || entries.length < 2) return null;
  const series = entries.filter(row => row.unit === first.unit && row.entry_type === first.entry_type
    && String(row.value).trim() && Number.isFinite(Number(row.value)) && Number.isFinite(Date.parse(row.measured_at))).reverse();
  if (series.length < 2) return null;
  const times = series.map(row => Date.parse(row.measured_at));
  const values = series.map(row => Number(row.value));
  const start = times[0], duration = times.at(-1) - start;
  if (duration <= 0) return null;
  const low = first.entry_type === 'pain_score' ? 0 : Math.min(...values);
  const high = first.entry_type === 'pain_score' ? 10 : Math.max(...values);
  const points = values.map((value, i) => [2 + 396 * (times[i] - start) / duration,
    high === low ? 45 : 85 - 80 * (value - low) / (high - low)]);
  const stamp = value => new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return <figure className="grid gap-1 text-xs text-muted-foreground">
    <figcaption>{SCALAR_VITAL_LABELS.get(first.entry_type) || 'Trend'} · {low === high ? low : `${low} – ${high}`} {formatVitalUnit(first.unit)}</figcaption>
    <svg aria-hidden="true" className="h-24 w-full text-primary" viewBox="0 0 400 90" preserveAspectRatio="none">
      {[5,45,85].map(y => <line key={y} x1="0" x2="400" y1={y} y2={y} stroke="currentColor" opacity=".15" />)}
      <polyline vectorEffect="non-scaling-stroke" fill="none" stroke="currentColor" strokeWidth="2" points={points.map(p => p.join(',')).join(' ')} />
      {points.map(([x, y], i) => <circle key={series[i].id} cx={x} cy={y} r="2.6" fill="currentColor" />)}
    </svg>
    <div className="flex flex-wrap justify-between gap-1"><span>{stamp(start)}</span><span>{stamp(times.at(-1))}</span></div>
  </figure>;
}

const sources = { 2: ['pain_score', '/10'], 3: ['blood_glucose', 'mmol/L'], 5: ['weight', 'kg'] };
function ReadingForm({ item, busy, run, encounterId, visitId, onSaved }) {
  const [input, setInput] = useState('');
  const [unit, setUnit] = useState(sources[item.code][1]);
  const [unknown, setUnknown] = useState(false);
  async function submit(event) {
    event.preventDefault();
    if (busy || unknown || input === '' || !encounterId) return;
    const outcome = await run('round', {
      encounter_id: encounterId, visit_id: visitId || undefined, measured_at: new Date().toISOString(),
      readings: [{ entry_type: sources[item.code][0], value: input, unit }],
    });
    if (outcome === 'saved') { setInput(''); onSaved(); }
    if (outcome === 'unconfirmed') setUnknown(true);
  }
  return <form onSubmit={submit}>
    <fieldset disabled={busy || unknown} className="grid gap-3">
      <legend className="mb-2 text-sm font-medium">{item.code === 2 ? 'Pain score' : item.title} · now</legend>
      {item.code === 2 ? <div className="grid grid-cols-6 gap-1 @xl:grid-cols-11">
        {Array.from({ length: 11 }, (_, i) => <Button key={i} type="button" className="min-w-0 px-1" aria-pressed={input === String(i)}
          variant={input === String(i) ? 'default' : 'outline'} onClick={() => setInput(String(i))}>{i}</Button>)}
      </div> : <div className="flex flex-wrap items-center gap-2">
        <Input className="min-w-24 flex-1" aria-label={item.title} type="number" min="0" step="any" required value={input} onChange={e => setInput(e.target.value)} />
        {item.code === 3 ? <select className="h-10 rounded-md border bg-background px-2" aria-label="Glucose unit" value={unit} onChange={e => { setUnit(e.target.value); setInput(''); }}>
          <option>mmol/L</option><option>mg/dL</option>
        </select> : unit}
      </div>}
      <Button className="justify-self-start" type="submit" disabled={!input || (item.code !== 2 && !/^\d*\.?\d+$/.test(input)) || (item.code !== 2 && !(Number(input) > 0))}>Save observation</Button>
    </fieldset>
    {unknown && <p role="alert">Save unconfirmed. Check the Chronicle before recording this reading again.</p>}
  </form>;
}

export default function LinkedObservations({ item, entries, monitoring, busy, canWrite, current, wardEntry, encounterId, run, nurse, fluid }) {
  const [record, setRecord] = useState(nurse);
  const latest = entries[0];
  if (item.code === 6) return <div className="grid gap-3">
    {fluid?.isSuccess && <dl className="grid grid-cols-3 gap-2 text-sm">
      {[['Intake', fluid.data.total_intake_ml], ['Output', fluid.data.total_output_ml], ['Net', fluid.data.net_ml]].map(([key, n]) =>
        <div key={key}><dt>{key}</dt><dd className="font-mono">{n} mL</dd></div>)}
    </dl>}
    {fluid?.isSuccess && <p className="text-xs text-muted-foreground">Today · UTC · {fluid.data.entry_count} entries</p>}
    {fluid?.isError && <p role="alert">Fluid totals unavailable.</p>}
    {current && monitoring.onFluids && <Button disabled={busy} onClick={monitoring.onFluids}>Open fluid balance</Button>}
  </div>;
  const quick = (sources[item.code] || !wardEntry) && canWrite && encounterId;
  const Entry = sources[item.code] ? ReadingForm : ClinicalRound;
  return <div className="grid gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      {latest && <div><p className="font-mono text-xl">{latest.value} {formatVitalUnit(latest.unit)}</p>
        <p className="text-xs text-muted-foreground">{SCALAR_VITAL_LABELS.get(latest.entry_type)} · {new Date(latest.measured_at).toLocaleString()}</p></div>}
      {quick ? <Button type="button" disabled={busy} variant={record ? 'outline' : 'default'} onClick={() => setRecord(!record)}>{record ? 'Cancel entry' : 'Record'}</Button>
        : wardEntry && <Button disabled={busy} onClick={wardEntry}>Record vitals</Button>}
    </div>
    {quick && record && <Entry item={item} onSaved={() => setRecord(false)} busy={busy} run={run} encounterId={encounterId} visitId={monitoring.visitId} />}
    {!entries.length && <p className="text-sm text-muted-foreground">No matching readings in the loaded observations.</p>}
    {entries.length > 0 && <>
      <TrendLine entries={entries} />
      <Table size="sm" className="min-w-0! table-fixed" aria-label="Chronicle observations">
        <TableHeader><TableColumn isRowHeader>Observed at</TableColumn><TableColumn>Reading</TableColumn></TableHeader>
        <TableBody>{entries.map(row => <TableRow key={row.id} id={row.id}>
          <TableCell><time dateTime={row.measured_at}>{new Date(row.measured_at).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</time></TableCell>
          <TableCell><span className="text-muted-foreground">{SCALAR_VITAL_LABELS.get(row.entry_type)}</span> <span className="font-mono">{row.value} {formatVitalUnit(row.unit)}</span></TableCell>
        </TableRow>)}</TableBody>
      </Table>
    </>}
    {item.code === 1 && monitoring.onTrends && <Button type="button" variant="outline" onClick={() => monitoring.onTrends('vitals')}>Review vital signs trends</Button>}
  </div>;
}
