import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { noteWorkspaceApi } from '../api/workspace';
import { readTemplateEvidence } from '../api/templateHistory';
import { noteKeys } from '../keys';

const labels = { submit: 'Submit for review', publish: 'Publish revision', withdraw: 'Withdraw draft' };

export function TemplateReviewPanel({ source, scope, controller, onDraft, onDenied, locked }) {
  const [decision, setDecision] = useState(null);
  const [attempted, setAttempted] = useState(false);
  const query = useQuery({
    queryKey: noteKeys.templateReview(scope, source.id),
    queryFn: ({ signal }) => readTemplateEvidence(() => noteWorkspaceApi.review(source.id, { signal }), signal, onDenied),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
  });
  const retained = controller.frozen?.kind === 'templateReviewDecision' && controller.frozen.source.id === source.id;
  if (retained && controller.unknown) return null;
  if (query.isError) return <Alert variant="destructive"><AlertDescription>Review could not be loaded. <Button type="button" variant="link" onClick={() => query.refetch()}>Reload review</Button></AlertDescription></Alert>;
  if (!query.isFetchedAfterMount || query.isFetching || !query.data) return <p role="status">Loading revision review…</p>;
  const review = query.data;
  if (review.current_revision_id !== source.current_revision_id) return <p role="status">The current revision changed. Reopen the template to continue.</p>;
  const proposal = review.open_proposal;
  const selected = proposal && decision?.id === proposal.id ? decision.action : null;
  const available = { submit: review.can_submit, publish: review.can_publish, withdraw: review.can_withdraw };
  const submit = () => {
    if (!selected || !available[selected] || locked || !proposal) return;
    setAttempted(true);
    setDecision(null);
    controller.run({ kind: 'templateReviewDecision', source, reviewedProposal: proposal, payload: { action: selected, client_request_id: crypto.randomUUID(), proposal_id: proposal.id } });
  };
  return <section aria-label="Revision review" className="flex min-w-0 flex-col items-start gap-3 rounded-xl border p-4">
    <h3 className="font-medium">Revision review</h3>
    {retained && controller.saved && <p role="status">{controller.saved.proposal.status === 'published' ? 'Revision published.' : controller.saved.proposal.status === 'submitted' ? 'Revision submitted for review.' : 'Draft withdrawn.'}</p>}
    {(retained || attempted) && controller.error && <p role="alert">{controller.error}</p>}
    {proposal ? <>
      <p className="font-medium">{proposal.title}</p>
      <p className="text-sm text-muted-foreground">{proposal.status === 'submitted' ? 'Awaiting publication' : 'Draft'} · {proposal.is_active ? 'Available after publication' : 'Inactive after publication'}</p>
      {proposal.base_revision_id !== source.current_revision_id && <p role="status">The current revision changed. Withdraw this draft to start again.</p>}
      {proposal.change_summary && <p className="whitespace-pre-wrap break-words text-sm">{proposal.change_summary}</p>}
      <details className="w-full min-w-0 rounded-lg border p-3" open={selected ? true : undefined}><summary className="cursor-pointer text-sm font-medium">Draft content</summary><pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-words text-sm">{proposal.body_template}</pre></details>
      <div className="flex flex-wrap gap-2">
        {selected ? <><Button type="button" disabled={locked || !available[selected]} onClick={submit}>Confirm {labels[selected].toLowerCase()}</Button><Button type="button" variant="outline" onClick={() => setDecision(null)}>Cancel</Button></>
          : Object.entries(labels).filter(([action]) => available[action]).map(([action, label]) => <Button type="button" key={action} variant="outline" disabled={locked} onClick={() => { controller.reset(); setDecision({ action, id: proposal.id }); }}>{label}</Button>)}
      </div>
    </> : <>{!controller.saved && <p className="text-sm text-muted-foreground">No draft awaiting review.</p>}{review.can_propose && <Button type="button" variant="outline" disabled={locked} onClick={() => onDraft(source)}>Draft a revision for review</Button>}</>}
  </section>;
}
