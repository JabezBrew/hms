import { chartDiscontinuationReasonStatus } from '@/lib/api/v2/configuredChartCommandWriteScope';

export function DiscontinuationReason({ assignment }) {
  const reason = assignment.discontinuation?.reason;
  if (assignment.status !== 'discontinued' || chartDiscontinuationReasonStatus(reason) !== 'valid') return null;
  return <dl className="space-y-1 text-sm">
    <dt className="font-medium">Discontinuation reason</dt>
    <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{reason}</dd>
  </dl>;
}
