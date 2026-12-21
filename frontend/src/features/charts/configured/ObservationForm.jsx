import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { BODY_MAP_REGIONS, BODY_MAP_SIDES, BODY_MAP_SURFACES } from '@/components/charts/bodyMapUtils';
import { chartDraft } from './model';

function SelectInput({ id, value, onChange, required, options }) {
  return <select id={id} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm" required={required} value={value || ''} onChange={event => onChange(event.target.value)}>
    <option value="">Choose</option>
    {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select>;
}

function BodyMapInput({ id, value, onChange, required }) {
  const body = value || {};
  const selections = [
    ['surface', 'Surface', BODY_MAP_SURFACES.map(value => ({ value, label: value }))],
    ['side', 'Side', BODY_MAP_SIDES.map(value => ({ value, label: value }))],
    ['region', 'Region', BODY_MAP_REGIONS],
  ];
  return <div className="grid gap-2 @lg:grid-cols-2">
    {selections.map(([key, label, options]) => <label key={key} className="grid gap-1 text-xs" htmlFor={`${id}-${key}`}>{label}<SelectInput id={`${id}-${key}`} required={required || Object.values(body).some(Boolean)} options={options} value={body[key]} onChange={next => onChange({ ...body, [key]: next })} /></label>)}
    <label className="grid gap-1 text-xs">Marker label<Input maxLength={100} value={body.marker_label || ''} onChange={event => onChange({ ...body, marker_label: event.target.value || null })} /></label>
  </div>;
}

function FieldControl({ field, value, onChange }) {
  const { key, label, required, rule } = field;
  const id = `chart-observation-${key}`;
  switch (rule.kind) {
    case 'numeric':
    case 'scale':
      return <label className="grid gap-1 text-sm">{label}{rule.bounds.unit ? ` (${rule.bounds.unit})` : ''}
        <Input type="number" min={rule.bounds.min ?? undefined} max={rule.bounds.max ?? undefined} step={rule.step ?? 'any'} required={required} value={value ?? ''} onChange={event => onChange(event.target.value)} />
      </label>;
    case 'select':
    case 'boolean':
      return <label className="grid gap-1 text-sm" htmlFor={id}>{label}<SelectInput id={id} required={required} value={value} onChange={onChange} options={rule.options || [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]} /></label>;
    case 'multi_select': {
      const checked = new Set(value);
      return <fieldset className="space-y-1 text-sm"><legend>{label}</legend>{rule.options.map(option => <label key={option.value} className="flex items-center gap-2">
        <input type="checkbox" checked={checked.has(option.value)} onChange={event => onChange(event.target.checked ? [...checked, option.value] : [...checked].filter(choice => choice !== option.value))} />{option.label}
      </label>)}</fieldset>;
    }
    case 'paired':
      return <fieldset className="space-y-1 text-sm"><legend>{label}</legend><div className="grid gap-2 @lg:grid-cols-2">{rule.components.map(part => <label key={part.key} className="grid gap-1 text-xs">{part.label}{part.bounds.unit ? ` (${part.bounds.unit})` : ''}
        <Input type="number" step="any" min={part.bounds.min ?? undefined} max={part.bounds.max ?? undefined} required={required || Object.values(value || {}).some(Boolean)} value={value?.[part.key] ?? ''} onChange={event => onChange({ ...value, [part.key]: event.target.value })} />
      </label>)}</div></fieldset>;
    case 'body_map':
      return <fieldset className="space-y-1 text-sm"><legend>{label}</legend><BodyMapInput id={id} value={value} onChange={onChange} required={required} /></fieldset>;
    case 'text_area':
      return <label className="grid gap-1 text-sm">{label}<Textarea required={required} maxLength={rule.max_length} value={value ?? ''} onChange={event => onChange(event.target.value)} /></label>;
    default:
      return <label className="grid gap-1 text-sm">{label}<Input type={rule.kind === 'time' ? 'time' : 'text'} required={required} maxLength={rule.max_length} value={value ?? ''} onChange={event => onChange(event.target.value)} /></label>;
  }
}

export function ObservationForm({ assignment, busy, frozen, onSubmit, onRetry }) {
  const [raw, setRaw] = useState({});
  const [time, setTime] = useState('');
  const draft = chartDraft(assignment.template.schema.fields, raw);

  return <form className="space-y-3" onSubmit={event => {
    event.preventDefault();
    if (busy || frozen) return;
    const measured = time ? new Date(time) : new Date();
    if (!Number.isFinite(measured.getTime())) return;
    onSubmit({ client_request_id: crypto.randomUUID(), assignment_version: assignment.version, measured_at: measured.toISOString(), values: draft.submitted });
  }}>
    <fieldset disabled={busy || frozen} className="space-y-3">
      <legend className="font-medium">Record observation</legend>
      <label className="grid gap-1 text-sm">Observed at (optional)<Input type="datetime-local" value={time} onChange={event => setTime(event.target.value)} /></label>
      <div className="grid gap-3 @lg:grid-cols-2">{draft.fields.map(field => <FieldControl key={field.key} field={field} value={raw[field.key]} onChange={value => setRaw(current => ({ ...current, [field.key]: value }))} />)}</div>
      <Button type="submit" disabled={!Object.keys(draft.submitted).length}>Save observation</Button>
    </fieldset>
    {frozen && <Button type="button" variant="outline" disabled={busy} onClick={onRetry}>Retry unchanged observation</Button>}
  </form>;
}
