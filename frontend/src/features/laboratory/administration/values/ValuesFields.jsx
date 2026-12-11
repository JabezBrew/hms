import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { harmonisedChemistryReference, hasPublishedChemistryDraft, MAX_RANGES, priceInput, publishedChemistryDraft, publishedRangeCitation } from './model';

export function ValuesDisplay({ kind, value }) {
  const { list_price: price, reference_ranges: ranges } = value;
  return <div className="grid min-w-0 gap-3 text-sm">
    <dl><dt className="text-muted-foreground">GHS list price</dt><dd>{price === null ? 'Unconfigured' : `GHS ${priceInput(price)}`}</dd></dl>
    {kind === 'test' && (ranges.length ? <Table aria-label="Configured reference ranges" size="sm" selectionMode="none">
      <TableHeader><TableColumn isRowHeader>Range label</TableColumn><TableColumn>Lower threshold</TableColumn><TableColumn>Upper threshold</TableColumn><TableColumn>Unit</TableColumn><TableColumn>Source citation</TableColumn></TableHeader>
      <TableBody items={ranges}>{range => <TableRow id={range.label} textValue={range.label}>
        <TableCell className="min-w-28 whitespace-normal [overflow-wrap:anywhere]">{range.label}</TableCell>
        <TableCell>{range.lower ?? '—'}</TableCell><TableCell>{range.upper ?? '—'}</TableCell>
        <TableCell className="min-w-20 whitespace-normal [overflow-wrap:anywhere]">{range.unit}</TableCell>
        <TableCell className="min-w-36 whitespace-normal [overflow-wrap:anywhere]">{range.source_citation}</TableCell>
      </TableRow>}</TableBody>
    </Table> : <p className="text-muted-foreground">No configured reference ranges</p>)}
  </div>;
}

export function ValuesReceipt({ receipt }) {
  return <div className="grid min-w-0 gap-4">
    <p role="status">{receipt.changed ? 'Catalogue values recorded' : 'Review recorded without a change'}</p>
    <ValuesDisplay kind={receipt.after.kind} value={receipt.after.values} />
    <dl className="grid min-w-0 gap-2 text-sm [overflow-wrap:anywhere]">
      <div><dt className="text-muted-foreground">Reason</dt><dd>{receipt.reviewed_input.reason}</dd></div>
      <div><dt className="text-muted-foreground">Recorded version</dt><dd>{receipt.after.version}</dd></div>
    </dl>
  </div>;
}

const fields = [
  ['label', 'Range label', true, 120], ['lower', 'Lower threshold', false, 12], ['upper', 'Upper threshold', false, 12],
  ['unit', 'Unit', true, 30], ['source_citation', 'Source citation', true, 500],
];
const blank = () => ({ key: crypto.randomUUID(), label: '', lower: '', upper: '', unit: '', source_citation: '' });

function PublishedRangeSource({ apply }) {
  const id = useId();
  const [draft, setDraft] = useState({ reference: '', assay: '', specimen: '', population: '', sourceVersion: '' });
  const [error, setError] = useState(null);

  function applyCitation() {
    try {
      apply(publishedRangeCitation(draft));
      setError(null);
    } catch (failure) {
      setError(failure.message);
    }
  }

  return <details className="min-w-0 sm:col-span-2">
    <summary className="cursor-pointer text-sm font-medium">Use a published source</summary>
    <div className="mt-3 grid gap-3 sm:grid-cols-2">
      <p className="text-sm text-muted-foreground sm:col-span-2">Check the range against the facility’s method and population before using it clinically. <a className="underline" href={harmonisedChemistryReference} target="_blank" rel="noreferrer">RCPA Manual, Table 6</a></p>
      {Object.entries({ reference: 'Publication and table or entry', assay: 'Assay or method', specimen: 'Specimen', population: 'Applicable patient group', sourceVersion: 'Source version or date (optional)' })
        .map(([field, label]) => <div className="grid min-w-0 gap-1.5" key={field}>
          <Label htmlFor={`${id}-${field}`}>{label}</Label>
          <Input id={`${id}-${field}`} maxLength={300} value={draft[field]}
            onChange={event => { const value = event.target.value; setDraft(current => ({ ...current, [field]: value })); setError(null); }} />
        </div>)}
      {error && <p className="text-sm text-destructive sm:col-span-2" role="alert">{error}</p>}
      <Button type="button" variant="outline" className="w-fit" onClick={applyCitation}>Apply citation</Button>
    </div>
  </details>;
}

function PublishedDraft({ testName, append, full }) {
  const id = useId();
  const [assay, setAssay] = useState('');
  const [error, setError] = useState(null);
  return <div className="grid gap-2 rounded-lg border p-3">
    <Label htmlFor={id}>Facility assay for {testName}</Label>
    <Input id={id} maxLength={150} value={assay} onChange={event => { setAssay(event.target.value); setError(null); }} />
    <Button type="button" variant="outline" className="w-fit" disabled={full || !assay.trim()} onClick={() => {
      try { append(publishedChemistryDraft(testName, assay)); setError(null); }
      catch (failure) { setError(failure.message); }
    }}>Add RCPA draft</Button>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>;
}

export function ValuesFields({ kind, draft, update, disabled, testName }) {
  const setRange = (key, field, value) => update('ranges', draft.ranges.map(row => row.key === key ? { ...row, [field]: value } : row));
  return <fieldset disabled={disabled} className="grid min-w-0 gap-4">
    <div className="grid gap-1.5"><Label htmlFor="catalogue-price">GHS list price</Label>
      <Input id="catalogue-price" inputMode="decimal" maxLength={11} aria-describedby="catalogue-price-help" value={draft.price} onChange={event => update('price', event.target.value)} />
      <p id="catalogue-price-help" className="text-sm text-muted-foreground">Leave blank when unconfigured. Billing uses its own service prices.</p>
    </div>
    {kind === 'test' && <div className="grid gap-3">
      <h3 className="font-medium">Reference ranges</h3>
      <p className="text-sm text-muted-foreground">Enter at least one threshold and cite its source. Catalogue ranges are for review. Result assessment is recorded separately.</p>
      {hasPublishedChemistryDraft(testName) && <PublishedDraft testName={testName} full={draft.ranges.length >= MAX_RANGES}
        append={range => update('ranges', [...draft.ranges, { ...range, key: crypto.randomUUID() }])} />}
      {draft.ranges.map((row, index) => <fieldset key={row.key} className="grid min-w-0 gap-3 rounded-lg border p-3 sm:grid-cols-2">
        <legend className="px-1 text-sm font-medium">Reference range {index + 1}</legend>
        {fields.map(([field, label, required, limit]) => <div key={field} className={`grid min-w-0 gap-1.5 ${field === 'source_citation' ? 'sm:col-span-2' : ''}`}>
          <Label htmlFor={`${row.key}-${field}`}>{label}</Label>
          <Input id={`${row.key}-${field}`} maxLength={limit * (required ? 2 : 1)} required={required}
            inputMode={field === 'lower' || field === 'upper' ? 'decimal' : undefined}
            value={row[field] ?? ''} onChange={event => setRange(row.key, field, event.target.value)} />
        </div>)}
        <PublishedRangeSource apply={citation => setRange(row.key, 'source_citation', citation)} />
        <Button type="button" variant="outline" className="w-fit" aria-label={`Remove reference range ${index + 1}`}
          onClick={() => update('ranges', draft.ranges.filter(range => range.key !== row.key))}>Remove range</Button>
      </fieldset>)}
      <Button type="button" variant="outline" className="w-fit" disabled={draft.ranges.length >= MAX_RANGES}
        onClick={() => update('ranges', [...draft.ranges, blank()])}>Add reference range</Button>
    </div>}
    <div className="grid gap-1.5"><Label htmlFor="catalogue-values-reason">Reason</Label>
      <Input id="catalogue-values-reason" value={draft.reason} onChange={event => update('reason', event.target.value)} maxLength={2000} required />
    </div>
  </fieldset>;
}
