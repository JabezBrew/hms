import { exceptionReasons, isolationCounts } from './exceptionModel';

export function TransferExceptionReceipt({ receipt }) {
  const isolation = receipt.kind === 'isolation_recorded';
  return <div className="grid min-w-0 gap-4 text-sm">
    <p className="font-medium">{isolation ? 'Isolation recorded' : 'Source stock release recorded'}</p>
    <dl className="grid gap-2">
      <div><dt className="text-muted-foreground">Transfer reference</dt><dd className="break-all font-mono">{receipt.transfer_id}</dd></div>
      <div><dt className="text-muted-foreground">Recorded unit</dt><dd><code className="break-all whitespace-pre-wrap">{JSON.stringify(receipt.reviewed.expected_unit)}</code></dd></div>
      <div><dt className="text-muted-foreground">Recorded at</dt><dd><time className="break-all" dateTime={receipt.recorded_at}>{receipt.recorded_at}</time></dd></div>
      {isolation && <div><dt className="text-muted-foreground">Reason</dt><dd>{exceptionReasons.get(receipt.reviewed.reason)}</dd></div>}
    </dl>
    <details className="rounded-xl border p-3">
      <summary className="cursor-pointer font-medium">Recorded counts for {receipt.reviewed.lines.length} {receipt.reviewed.lines.length === 1 ? 'lot' : 'lots'}</summary>
      <ul className="mt-3 max-h-64 space-y-3 overflow-y-auto">
        {receipt.reviewed.lines.map(line => <li key={line.allocation_no} className="grid gap-1 border-t pt-3">
          <p>Allocation {line.allocation_no}</p>
          <p className="break-all font-mono text-xs">{line.source_batch_id}</p>
          {isolation ? Object.entries(isolationCounts).map(([key, label]) => <p key={key}>{label} {line[key]}</p>)
            : <p>Physically verified quantity {line.verified_physical_quantity}</p>}
        </li>)}
      </ul>
    </details>
  </div>;
}
