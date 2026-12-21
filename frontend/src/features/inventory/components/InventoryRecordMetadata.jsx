// Keep exact identifiers and source timestamps available without crowding out
// the name, operational details or available actions.
export function InventoryRecordMetadata({ label, record }) {
  return (
    <details className="min-w-0 border-t pt-3 text-sm">
      <summary className="cursor-pointer font-medium focus-visible:outline-2 focus-visible:outline-ring">
        Reference and dates
      </summary>
      <dl className="mt-3 grid min-w-0 gap-3 [overflow-wrap:anywhere] @xl/record:grid-cols-2">
        <div className="col-span-full">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-mono">{record.id}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Created</dt>
          <dd className="font-mono">{record.created_at}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Last change</dt>
          <dd>{record.catalog_changed_at ? <span className="font-mono">{record.catalog_changed_at}</span> : 'No change recorded'}</dd>
        </div>
      </dl>
    </details>
  );
}
