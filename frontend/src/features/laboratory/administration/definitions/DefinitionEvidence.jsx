import { Badge } from '@/components/ui/badge';
import { RawValue } from '../components/CatalogDetail';
const labels = [['code', 'Permanent code'], ['name', 'Name'], ['category', 'Category'], ['specimen_type', 'Specimen type'], ['result_unit', 'Result unit']];
export function DefinitionValues({ value }) {
  return <dl className="grid min-w-0 gap-4 text-sm sm:grid-cols-2">{labels.map(([key, label]) => <div key={key} className="min-w-0"><dt className="text-muted-foreground">{label}</dt><dd><RawValue value={value[key]} /></dd></div>)}
    <div><dt className="text-muted-foreground">Catalog version</dt><dd className="font-mono [overflow-wrap:anywhere]">{value.version}</dd></div>
    <div><dt className="text-muted-foreground">Availability</dt><dd><Badge variant="secondary">{value.is_active ? 'Active' : 'Inactive'}</Badge></dd></div>
    <div><dt className="text-muted-foreground">System default</dt><dd>{value.is_system_default ? 'Yes' : 'No'}</dd></div>
    <div><dt className="text-muted-foreground">Facility modified</dt><dd>{value.is_facility_modified ? 'Yes' : 'No'}</dd></div>
  </dl>;
}
export function RevisionEvidence({ value }) {
  return <div className="flex min-w-0 flex-col gap-5">
    <p className="text-sm">{value.action === 'create' ? 'Custom test created' : value.changed ? 'Definition corrected' : 'Reviewed correction recorded without changing the definition'}</p>
    <p className="font-mono text-xs [overflow-wrap:anywhere]">Recorded {value.recorded_at} · Reviewer {value.recorded_by_user_id}</p>
    {value.before ? <section aria-label="Recorded definition before"><h3 className="mb-3 font-heading text-base font-semibold">Recorded before</h3><DefinitionValues value={value.before} /></section> : <p>No earlier definition was captured by this creation.</p>}
    <section aria-label="Recorded definition after"><h3 className="mb-3 font-heading text-base font-semibold">Recorded after</h3><DefinitionValues value={value.after} /></section>
    <p className="text-xs text-muted-foreground">This is an exact retained revision. Current state and other revisions may differ.</p>
  </div>;
}
export function DefinitionReceipt({ value }) {
  return <section aria-label="Original test definition receipt" className="flex min-w-0 flex-col gap-4">
    <p className="font-mono text-xs [overflow-wrap:anywhere]">Original request {value.client_request_id}</p>
    <p className="text-sm text-muted-foreground">Recorded reason</p><pre className="whitespace-pre-wrap break-all rounded-md border bg-muted/30 p-3 text-sm">{JSON.stringify(value.reviewed_input.input.reason)}</pre>
    <RevisionEvidence value={value.revision} />
  </section>;
}
