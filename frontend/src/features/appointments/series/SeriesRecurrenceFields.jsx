import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Label as AriaLabel, Radio, RadioGroup } from 'react-aria-components';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { seriesApi } from './api';

const frequencies = [
  { value: 'daily', label: 'Daily', unit: 'days' },
  { value: 'weekly', label: 'Weekly', unit: 'weeks' },
  { value: 'monthly', label: 'Monthly', unit: 'months' },
];
const frequencyUnits = Object.fromEntries(frequencies.map(({ value, unit }) => [value, unit]));

export function SeriesRecurrenceFields({ context, anchor, onPreview }) {
  const id = useId();
  const request = useRef(null);
  const [frequency, setFrequency] = useState('weekly');
  const [interval, setInterval] = useState('1');
  const [count, setCount] = useState('4');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const every = Number(interval);
  const occurrences = Number(count);
  const valid = Number.isInteger(every) && every >= 1 && every <= 52
    && Number.isInteger(occurrences) && occurrences >= 2 && occurrences <= 50;
  const unit = frequencyUnits[frequency];

  useLayoutEffect(() => () => request.current?.abort(), []);

  async function preview() {
    if (!valid || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailure(null);
    try {
      const slots = await seriesApi.previewRecurrence({
        patient_id: context.patientId,
        clinic_id: context.clinicId,
        service_id: context.serviceId,
        anchor_session_id: anchor.session_id,
        anchor_starts_at: anchor.start,
        anchor_ends_at: anchor.end,
        frequency,
        interval: every,
        occurrence_count: occurrences,
      }, { signal: controller.signal });
      if (!controller.signal.aborted) onPreview(slots);
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = error?.data?.error?.code;
      if (code === 'appointment_series_recurrence_unavailable') {
        setFailure('At least one date has no unique available slot. Change the pattern or choose individual slots.');
      } else if (code === 'invalid_appointment_series_recurrence') {
        setFailure('Choose a pattern that fits within the next 180 days.');
      } else {
        setFailure('Matching appointment slots could not be loaded.');
      }
    } finally {
      request.current = null;
      setBusy(false);
    }
  }

  return <section className="grid gap-3 rounded-xl border p-3" aria-label="Repeat selected appointment">
    <RadioGroup value={frequency} onChange={setFrequency} isDisabled={busy} className="grid gap-2">
      <AriaLabel className="text-sm font-medium">Repeat selected appointment</AriaLabel>
      <div className="flex flex-wrap gap-2">
        {frequencies.map(({ value, label }) => <Radio key={value} value={value} className="cursor-pointer rounded-lg border px-3 py-2 text-sm outline-none data-[focus-visible]:ring-2 data-[focus-visible]:ring-ring data-[selected]:border-primary data-[selected]:bg-accent data-[disabled]:opacity-50">{label}</Radio>)}
      </div>
    </RadioGroup>
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="grid gap-2"><Label htmlFor={`${id}-interval`}>Repeat every ({unit})</Label><Input id={`${id}-interval`} type="number" min={1} max={52} value={interval} disabled={busy} onChange={(event) => setInterval(event.target.value)} /></div>
      <div className="grid gap-2"><Label htmlFor={`${id}-count`}>Number of appointments</Label><Input id={`${id}-count`} type="number" min={2} max={50} value={count} disabled={busy} onChange={(event) => setCount(event.target.value)} /></div>
    </div>
    {frequency === 'monthly' && <p className="text-sm text-muted-foreground">Shorter months use their last day when needed.</p>}
    {failure && <Alert variant="destructive"><AlertDescription>{failure}</AlertDescription></Alert>}
    <Button type="button" variant="outline" className="justify-self-start" disabled={!valid || busy} onClick={preview}>{busy ? 'Finding slots…' : 'Find matching slots'}</Button>
  </section>;
}
