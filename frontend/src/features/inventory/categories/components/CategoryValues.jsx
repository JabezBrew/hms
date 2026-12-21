import { parentText } from '../model';
export function RawValue({ value }) {
  return <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{value === null ? 'No description (null)' : value === '' ? 'Empty text' : value}</span>;
}
export function CategoryValues({ value, compact = false }) {
  return <dl className={compact ? "grid min-w-0 gap-3 text-sm @sm/record:grid-cols-2" : "grid min-w-0 gap-3 text-sm"}>
    {!compact && <div className="min-w-0"><dt className="text-muted-foreground">Name</dt><dd><RawValue value={value.name} /></dd></div>}
    <div className="min-w-0"><dt className="text-muted-foreground">Description</dt><dd><RawValue value={value.description} /></dd></div>
    <div className="min-w-0"><dt className="text-muted-foreground">Direct parent</dt><dd className="[overflow-wrap:anywhere]">{Object.hasOwn(value, 'parent') ? parentText(value) : value.parent_id === null ? 'No direct parent' : 'Recorded direct parent'}{value.parent_id !== null && <span className="mt-1 block font-mono text-xs">{value.parent_id}</span>}</dd></div>
    {!compact && <div className="min-w-0"><dt className="text-muted-foreground">Revision</dt><dd className="font-mono">{value.version}</dd></div>}
  </dl>;
}
