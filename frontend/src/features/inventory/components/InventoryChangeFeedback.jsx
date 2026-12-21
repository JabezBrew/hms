import { useLayoutEffect, useRef } from 'react';
import { Checkbox } from '@/components/ui/checkbox';

// The submit action stays in the fixed footer. Reveal feedback inside the
// scrolling form without jumping again when the user ticks the acknowledgement.
export function InventoryChangeFeedback({
  error, commandError, review, consent, busy, setConsent, label, acknowledgement, children,
}) {
  const feedback = useRef(null);
  useLayoutEffect(() => {
    const target = feedback.current;
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: 'start', inline: 'nearest' });
  }, [error, commandError, review]);

  const showError = error || (commandError && !review);
  return <>
    {showError && (
      <div ref={feedback} role="alert" tabIndex={-1} className="grid gap-1 text-sm text-destructive">
        {error && <p>{error}</p>}
        {commandError && <p>{commandError}</p>}
      </div>
    )}
    {review && (
      <div className="grid min-w-0 gap-3">
        <p ref={showError ? null : feedback} tabIndex={-1} className="text-sm font-medium">
          Check the details, then tick the box below to acknowledge the change.
        </p>
        {children}
        <label className="flex items-start gap-3 text-sm">
          <Checkbox checked={consent} onCheckedChange={value => setConsent(value === true)}
            disabled={busy} aria-label={label} />
          <span>{acknowledgement}</span>
        </label>
      </div>
    )}
  </>;
}
