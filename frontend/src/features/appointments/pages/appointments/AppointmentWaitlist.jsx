import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { useClinicWaitlistEntry, useClinicWaitlistPage } from '@/features/referrals/hooks';
import { useAuth } from '@/lib/auth';
import { PageState } from '@/shared/components/page/PageState';
import { WaitlistRows } from './AppointmentScheduleSections';

function WaitlistPagination({ page, hasNext, busy, onNext, onPrevious }) {
  if (page === 1 && !hasNext) return null;

  return (
    <nav aria-label="Waitlist pages" className="flex flex-wrap items-center justify-between gap-3">
      <p aria-live="polite" className="text-sm text-muted-foreground">Page {page}</p>
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" disabled={page === 1 || busy} onClick={onPrevious}>
          Previous
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={!hasNext || busy} onClick={onNext}>
          Next
        </Button>
      </div>
    </nav>
  );
}

function WaitlistPage({ scope, onPromote }) {
  const [cursors, setCursors] = useState([null]);
  const query = useClinicWaitlistPage({
    cursor: cursors.at(-1) ?? undefined,
    page_size: 50,
    active_only: true,
  }, scope);
  const entries = query.data?.data ?? [];
  const nextCursor = query.isSuccess && query.data?.page?.has_next && query.data.page.next_cursor;
  const hasNext = Boolean(nextCursor && !cursors.includes(nextCursor));

  function goToNextPage() {
    setCursors((current) => current.includes(nextCursor) ? current : [...current, nextCursor]);
  }

  function goToPreviousPage() {
    setCursors((current) => current.length > 1 ? current.slice(0, -1) : current);
  }

  return (
    <div className="space-y-4">
      {query.isSuccess && (onPromote || !entries.length) && (
        <p className="text-sm text-muted-foreground">
          {entries.length
            ? 'Choose Promote to book an appointment for a waiting patient.'
            : 'Only active clinic requests appear here. New requests cannot be added from this list.'}
        </p>
      )}
      {query.isError ? (
        <PageState
          variant="error"
          title="Could not load the waitlist"
          fullHeight={false}
          action={() => query.refetch()}
        />
      ) : (
        <WaitlistRows
          entries={entries}
          isLoading={query.isPending}
          onPromote={onPromote}
          emptyTitle={cursors.length > 1 ? 'No entries on this page' : undefined}
        />
      )}
      <WaitlistPagination
        page={cursors.length}
        hasNext={hasNext}
        busy={query.isFetching}
        onNext={goToNextPage}
        onPrevious={goToPreviousPage}
      />
    </div>
  );
}

function LinkedWaitlistEntry({ scope, id, onPromote }) {
  const query = useClinicWaitlistEntry(id, scope);
  return (
    <div className="space-y-4">
      <Button asChild variant="outline" size="sm">
        <Link to="?tab=waitlist">View waitlist</Link>
      </Button>
      {query.isError ? (
        <PageState
          variant="error"
          title="Could not load the linked waitlist entry"
          fullHeight={false}
          action={() => query.refetch()}
        />
      ) : (
        <WaitlistRows
          entries={query.data ? [query.data] : []}
          isLoading={query.isPending}
          targetEntryId={query.data?.id}
          onPromote={onPromote}
          emptyTitle="Linked waitlist entry unavailable"
        />
      )}
    </div>
  );
}

export function AppointmentWaitlist({ targetEntryId, onPromote }) {
  const { user } = useAuth();
  const scope = useAuthScope(user);
  if (targetEntryId) {
    return <LinkedWaitlistEntry key={scope + ':' + targetEntryId} scope={scope} id={targetEntryId} onPromote={onPromote} />;
  }
  return <WaitlistPage key={scope} scope={scope} onPromote={onPromote} />;
}
