import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function NoteDraftControls({ slot, locked, saved, canDiscard, unknown }) {
  const { id, drafts, select, remove, newDraft } = slot;
  const discard = () => {
    if (window.confirm('Discard this unsaved draft?')) remove();
  };
  const alternatives = (drafts?.size || 0) > (drafts?.has(id) ? 1 : 0);
  if (!slot.retained && !alternatives) return null;
  return <div className="flex min-w-0 flex-wrap items-center gap-1">
    {alternatives && <div role="group" aria-label="Clinical note drafts" className="flex max-w-full divide-x overflow-x-auto rounded-lg border">
      {Array.from(drafts, ([key, draft]) => (
        <Button key={key} type="button" size="sm" variant="ghost"
          aria-pressed={key === id} disabled={locked} onClick={() => select(key)}
          className={cn('shrink-0 rounded-none px-2 text-xs', key === id && 'bg-secondary text-primary')}>
          {draft.source ? 'Amendment' : draft.copiedFrom ? 'Copy' : 'Draft'} {draft.number}
        </Button>
      ))}
    </div>}
    {!saved && !unknown && <Button type="button" variant="ghost" size="sm" className="px-2 text-xs" disabled={locked || !slot.retained} onClick={newDraft}>New draft</Button>}
    {canDiscard && <Button type="button" variant="ghost" size="sm" className="px-2 text-xs" disabled={locked} onClick={discard}>Discard draft</Button>}
  </div>;
}
