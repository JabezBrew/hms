import { observationLabel } from '../model';

const display = value => value === null ? 'Not recorded' : value === '' ? 'Blank text' : value.trim() === '' ? 'Whitespace recorded' : value;

export function OrderedDefinitionStatus({ definition, currentLabel = null }) {
  if (!definition) return null;
  return <div className="min-w-0 space-y-1 text-xs text-muted-foreground">
    <p>{observationLabel(definition)}</p>
    {definition.state === 'captured' && <time dateTime={definition.captured_at}>{new Date(definition.captured_at).toLocaleString()}</time>}
    {definition.state === 'legacy_unknown' && currentLabel !== null && <p className="break-words [overflow-wrap:anywhere]">Current label: {display(currentLabel)}</p>}
  </div>;
}

export function OrderedDefinitionDetails({ definition, currentLabel = null, compact = false, openInitially, children }) {
  if (!definition) return null;
  if (definition.state === 'legacy_unknown') return <OrderedDefinitionStatus definition={definition} currentLabel={currentLabel} />;
  return <details open={openInitially} className={compact ? "min-w-0 text-xs text-muted-foreground" : "min-w-0 rounded-md border border-border bg-card/50 p-3 text-sm"}>
    <summary className="cursor-pointer text-xs font-medium">{children || (compact ? 'Order details' : 'Definition recorded with order')}</summary>
    <p className="mt-2 text-xs text-muted-foreground">Recorded <time dateTime={definition.captured_at}>{new Date(definition.captured_at).toLocaleString()}</time></p>
    <dl className="mt-2 grid min-w-0 gap-2 sm:grid-cols-2">
      {[['Code', definition.code], ['Name', definition.name], ['Category', definition.category], ['Required specimen', definition.specimen_type], ['Catalog unit', definition.result_unit]].map(([label, value]) =>
        <div key={label} className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{display(value)}</dd></div>)}
    </dl>
  </details>;
}
