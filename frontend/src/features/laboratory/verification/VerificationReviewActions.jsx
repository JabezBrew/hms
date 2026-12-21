import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { verificationRuleAllowsReview, verificationRuleCopy } from './model';

export function VerificationActionButton({ purpose, rule, current = false, canReview = false, busy = false, onReview }) {
  const descriptionId = useId();
  const allowed = current && canReview && verificationRuleAllowsReview(purpose, rule);
  const message = !current
    ? 'Refresh the records to confirm current verification rules.'
    : !canReview
      ? 'Verification access is unavailable in this session.'
      : verificationRuleCopy(purpose, rule);
  return <div className="relative flex min-w-0 flex-col gap-1">
    <Button type="button" variant="outline" size="sm" disabled={!allowed || busy} aria-describedby={descriptionId}
      onClick={event => { event.stopPropagation(); if (allowed && !busy) onReview?.(event.currentTarget); }}>
      {busy ? 'Checking…' : purpose === 'order' ? 'Verify All' : 'Verify'}
    </Button>
    <p id={descriptionId} className={allowed ? "sr-only" : "text-xs text-muted-foreground"}>{message}</p>
  </div>;
}

// Presentation only. The local workflow rechecks exact current admission and
// authorization before dispatch, including when an old callback is held.
export function VerificationReviewActions({ workflow, onConfirm, onRefresh, onCancel }) {
  const descriptionId = useId();
  const message = workflow.phase === 'unknown'
    ? 'The verification outcome is unknown. Review the saved records before making another verification. Refreshing eligibility cannot confirm this request.'
    : workflow.phase === 'unavailable'
      ? 'Current verification rules could not be confirmed. Refresh the exact record before continuing.'
      : verificationRuleCopy(workflow.detail?.purpose, workflow.detail?.rule);
  return <div className="flex flex-col gap-3">
    <p id={descriptionId} role={['unknown', 'unavailable'].includes(workflow.phase) ? 'alert' : undefined} className="text-sm text-muted-foreground">{message}</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" onClick={onCancel} disabled={workflow.dismissalLocked}>Cancel</Button>
      <Button type="button" variant="outline" onClick={onRefresh} disabled={workflow.busy || workflow.locked}>Refresh verification review</Button>
      <Button type="button" onClick={onConfirm} disabled={workflow.busy || !workflow.canConfirm} aria-describedby={descriptionId}>
        {workflow.phase === 'writing' ? 'Verifying…' : workflow.busy ? 'Checking…' : workflow.detail?.purpose === 'order' ? 'Verify All' : 'Verify Result'}
      </Button>
    </div>
  </div>;
}
