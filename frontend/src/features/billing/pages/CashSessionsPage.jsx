/* oxlint-disable react-doctor/prefer-useReducer -- These components keep independent UI states; a reducer would add dispatch indirection without a shared transition invariant. */
import { formatBillingListCount } from '../billingListCount';
import { useBillingListParams } from '../hooks/useBillingListParams';
import Flag from 'lucide-react/dist/esm/icons/flag.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import Search from 'lucide-react/dist/esm/icons/search.js';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { useMemo, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { cn } from '@/lib/utils';
import { useAuth } from '@/lib/auth';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { userHasCapability } from '@/shared/lib/access';
import { useDebounce } from '@/hooks/use-debounce';
import { VirtualizedTable } from '@/components/ui/VirtualizedTable';
import { OpenCashDrawerForm } from '../components/OpenCashDrawerForm';
import { CloseCashSessionDialog } from '../components/CloseCashSessionDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { BillingPagination } from '@/features/billing/components/BillingPagination';
import { CashMovementDialog } from '@/features/billing/components/CashMovementDialog';
import { CashSessionReviewDialog } from '@/features/billing/components/CashSessionReviewDialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

import {
  useCashSessions,
  useCloseCashSession,
  useCurrentCashSession,
  useCashSessionTotals,
  useOpenCashSession,
  useReviewCashSession,
} from '@/features/billing/hooks';

const GHS_CURRENCY_FORMATTER = new Intl.NumberFormat('en-GH', {
  style: 'currency',
  currency: 'GHS',
  minimumFractionDigits: 2,
});

function CashSessionStatusBadge({ status }) {
  return (
    <span className={cn(
      "font-mono text-xs px-2 py-1 rounded inline-flex items-center gap-1",
      status === 'open' ? 'badge-chronicle-amber' : 'badge-chronicle-emerald'
    )}>
      {status === 'open' ? 'Open' : 'Closed'}
    </span>
  );
}

function createCashSessionColumns({
  canReview,
  onReviewSession,
  onMovements,
}) {
  return [
    {
      key: 'opened_at',
      header: 'Drawer / Opened',
      width: '192px',
      render: (row) => (
        <div>
          <p className="break-words text-sm font-medium">{row.drawer_code || 'Cash drawer'}</p>
          <p className="font-mono text-xs">{formatDateTime(row.opened_at)}</p>
          <p className="break-words text-xs text-muted-foreground">{row.opened_by_display_name || row.opened_by_name || '—'}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      width: '104px',
      render: (row) => <CashSessionStatusBadge status={row.status} />,
    },
    {
      key: 'cash',
      header: 'Expected Cash',
      width: '120px',
      headerClassName: 'text-right',
      cellClassName: 'text-right',
      render: (row) => (
        <span className="font-mono text-sm text-foreground">
          {row.status === 'closed' ? formatCurrency(row.expected_cash_amount) : '—'}
        </span>
      ),
    },
    {
      key: 'counted',
      header: 'Counted',
      width: '120px',
      headerClassName: 'text-right',
      cellClassName: 'text-right',
      render: (row) => (
        <span className="font-mono text-sm text-foreground">
          {row.status === 'closed' ? formatCurrency(row.counted_cash_amount) : '—'}
        </span>
      ),
    },
    {
      key: 'variance',
      header: 'Variance',
      width: '120px',
      headerClassName: 'text-right',
      cellClassName: 'text-right',
      render: (row) => (
        <span className={cn(
          "font-mono text-sm",
          row.status === 'closed' && (parseFloat(row.variance_cash_amount) !== 0) ? 'text-rose-600' : 'text-muted-foreground'
        )}>
          {row.status === 'closed' ? formatCurrency(row.variance_cash_amount) : '—'}
        </span>
      ),
    },
    {
      key: 'flag',
      header: 'Flag',
      width: '104px',
      render: (row) => (
        row.is_flagged ? (
          <span className="inline-flex items-center gap-1 font-mono text-xs px-2 py-1 rounded badge-chronicle-rose">
            <Flag className="size-3" />
            Flagged
          </span>
        ) : (
          <span className="font-mono text-xs text-muted-foreground/50">-</span>
        )
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      width: '190px',
      headerClassName: 'text-right',
      cellClassName: 'text-right',
      render: (row) => (
        <div className="flex flex-wrap justify-end gap-1">
          {onMovements ? (
            <Button variant="ghost" size="sm" className="text-xs h-8 px-2" onClick={() => onMovements(row)}>
              Movements
            </Button>
          ) : null}
          {canReview && row.status === 'closed' ? (
            <Button
              variant="ghost"
              size="sm"
              className="text-xs h-8 px-2"
              onClick={() => onReviewSession(row)}
            >
              Review
            </Button>
          ) : null}
        </div>
      ),
    },
  ];
}

function CashSessionsHeader({ onBack, onRefresh }) {
  return (
    <PageHeader
      title="Cash Sessions"
      description="Open a drawer or reconcile counted cash."
      actions={(
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={onBack}
            className="font-mono text-xs"
          >
            Back
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={onRefresh}
            className="font-mono text-xs"
          >
            <RefreshCw className="size-4 mr-2" />
            Refresh
          </Button>
        </div>
      )}
    />
  );
}

function CurrentSessionSection({
  closeCashSessionMutation,
  currentSession,
  currentTotalsData,
  scope,
  onOpenSession,
  onOpenCloseDialog,
  openCashSessionMutation,
  openFloat,
  setOpenFloat,
}) {
  return (
    <section className="@container rounded-2xl border border-border bg-card p-4">
      {currentSession ? (
        <div className="grid items-center gap-4 @[34rem]:grid-cols-[1fr_1fr_auto]">
          <div className="min-w-0">
            <h2 className="break-words text-base font-semibold">Current session · {currentSession.drawer_code || 'Cash drawer'}</h2>
            <p className="mt-1 text-sm text-muted-foreground">Opened {formatDateTime(currentSession.opened_at)}</p>
            <p className="text-sm text-muted-foreground">Opening float <span className="font-mono">{formatCurrency(currentSession.opening_float_amount)}</span></p>
          </div>
          <div>
            <p className="text-sm font-medium">Expected cash</p>
            <p className="font-mono text-xl font-medium">
              {currentTotalsData?.expected_cash_amount == null ? 'Unavailable' : formatCurrency(currentTotalsData.expected_cash_amount)}
            </p>
            <p className="text-xs text-muted-foreground">Includes float, movements and cash payments</p>
          </div>
          <Button
            className="justify-self-start"
            disabled={closeCashSessionMutation.isPending}
            onClick={onOpenCloseDialog}
          >
            Close Session
          </Button>
        </div>
      ) : isRustV2ApiMode() ? (
        <div className="grid items-center gap-3 @[48rem]:grid-cols-[minmax(12rem,1fr)_2fr]">
          <div>
            <h2 className="font-semibold">Start your cash session</h2>
            <p className="text-sm text-muted-foreground">Choose your drawer and enter the starting cash.</p>
          </div>
          <OpenCashDrawerForm key={scope} />
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1 basis-44 self-center">
            <h2 className="font-semibold">No open cash session</h2>
            <p className="text-sm text-muted-foreground">Enter the starting cash in the drawer.</p>
          </div>
          <div className="flex-1 space-y-2">
            <Label htmlFor="cash-opening-float">Opening float (GHS)</Label>
            <Input
              id="cash-opening-float"
              type="number"
              step="0.01"
              min="0"
              value={openFloat}
              onChange={(event) => setOpenFloat(event.target.value)}
              className="font-mono"
            />
          </div>
          <Button
            className="font-mono text-xs"
            disabled={openCashSessionMutation.isPending}
            onClick={onOpenSession}
          >
            {openCashSessionMutation.isPending ? (
              <>
                <LoadingSpinner className="size-4 mr-2" />
                Opening…
              </>
            ) : (
              'Open Session'
            )}
          </Button>
        </div>
      )}
    </section>
  );
}

function CashSessionsFilters({
  flagged,
  onFilterChange,
  onSearchChange,
  search,
  status,
  supportsFlagged,
  supportsSearch,
}) {
  return (
    <section aria-label="Session filters" className="@container">
      <div className="grid grid-cols-2 items-end gap-3 @[34rem]:grid-cols-[minmax(12rem,1fr)_9rem_10rem]">
        {supportsSearch && (
          <div className="col-span-full space-y-1 @[34rem]:col-span-1">
            <Label htmlFor="session-search">Search</Label>
            <div className="relative">
              <Search className="size-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                id="session-search"
                type="search"
                value={search}
                onChange={onSearchChange}
                placeholder="Drawer, notes or staff"
                className="pl-9 text-sm"
              />
            </div>
          </div>
        )}

        <div className="space-y-2">
          <Label htmlFor="session-status">Status</Label>
          <Select value={status} onValueChange={(value) => onFilterChange('status', value)}>
            <SelectTrigger id="session-status" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all" className="text-sm">All</SelectItem>
              <SelectItem value="open" className="text-sm">Open</SelectItem>
              <SelectItem value="closed" className="text-sm">Closed</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {supportsFlagged && (
          <div className="space-y-2">
            <Label htmlFor="session-flagged">Flagged</Label>
            <Select value={flagged} onValueChange={(value) => onFilterChange('flagged', value)}>
              <SelectTrigger id="session-flagged" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" className="text-sm">All</SelectItem>
                <SelectItem value="flagged" className="text-sm">Flagged only</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
    </section>
  );
}

function CashSessionsList({
  columns,
  currentPage,
  onPageChange,
  sessionsData,
  sessions,
}) {
  return (
    <section className="bg-card border border-border rounded-2xl p-3">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-base font-semibold text-foreground">Sessions</h2>
        <p className="font-mono text-xs text-muted-foreground">
          {formatBillingListCount(sessionsData, 'session')}
        </p>
      </div>

      {sessions.length === 0 ? (
        <p className="text-sm text-muted-foreground">No cash sessions found.</p>
      ) : (
        <VirtualizedTable
          rows={sessions}
          columns={columns}
          stickyColumn={1}
          threshold={50}
        />
      )}

      <BillingPagination
        data={sessionsData}
        itemLabel="sessions"
        onPageChange={onPageChange}
        page={currentPage}
        pageSize={20}
      />
    </section>
  );
}

function LegacyReviewCashSessionDialog({
  onSaveReview,
  reviewCashSessionMutation,
  reviewDialog,
  reviewNotes,
  setReviewDialog,
  setReviewNotes,
}) {
  return (
    <Dialog
      open={reviewDialog.open}
      onOpenChange={(next) => setReviewDialog((prev) => ({ ...prev, open: next }))}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Review Session</DialogTitle>
          <DialogDescription>
            Add an internal review note (admin only).
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <Label className="font-mono text-xs uppercase tracking-wider">Review Notes</Label>
          <Textarea
            rows={4}
            value={reviewNotes}
            onChange={(event) => setReviewNotes(event.target.value)}
            placeholder="Add notes about variance, investigation steps, approvals..."
          />
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            className="font-mono text-xs"
            onClick={() => setReviewDialog({ open: false, session: null })}
          >
            Cancel
          </Button>
          <Button
            className="font-mono text-xs"
            disabled={reviewCashSessionMutation.isPending || !reviewDialog.session}
            onClick={onSaveReview}
          >
            {reviewCashSessionMutation.isPending ? (
              <>
                <LoadingSpinner className="size-4 mr-2" />
                Saving…
              </>
            ) : (
              'Save'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function CashSessionsPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const reviewScope = useAuthScope(user);
  const [searchParams, setSearchParams, { search }] = useBillingListParams('billing:cashSessionFilters');
  const rustV2Mode = isRustV2ApiMode();

  const currentPage = parseInt(searchParams.get('page') || '1', 10);
  const status = searchParams.get('status') || 'all';
  const flagged = searchParams.get('flagged') || 'all';
  const debouncedSearch = useDebounce(search, 250);

  const filters = useMemo(() => {
    const params = { page: currentPage, page_size: 20 };
    if (debouncedSearch) params.search = debouncedSearch;
    if (status !== 'all') params.status = status;
    if (flagged === 'flagged') params.is_flagged = 'true';
    return params;
  }, [currentPage, debouncedSearch, status, flagged]);

  const {
    data: sessionsData,
    isLoading,
    error,
    refetch,
  } = useCashSessions(filters);

  const { data: currentSessionData, refetch: refetchCurrent, isPending: checkingSession, isError: sessionError } = useCurrentCashSession();
  const currentSession = currentSessionData?.session || null;
  const { data: currentTotalsData } = useCashSessionTotals(currentSession?.id, { enabled: !!currentSession?.id });

  const openCashSessionMutation = useOpenCashSession();
  const closeCashSessionMutation = useCloseCashSession();
  const reviewCashSessionMutation = useReviewCashSession();

  const [openFloat, setOpenFloat] = useState('0.00');
  const [closingSessionId, setClosingSessionId] = useState(null);
  const [reviewDialog, setReviewDialog] = useState({ open: false, session: null });
  const [reviewNotes, setReviewNotes] = useState('');
  const [movementDialog, setMovementDialog] = useState(null);

  const sessions = sessionsData?.results || [];

  const canReview = rustV2Mode ? userHasCapability(user, 'billing.manage') : user?.role === 'admin';

  const handleSearchChange = useCallback((event) => {
    const value = event.target.value;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('page', '1');
      return next;
    }, { filters: { search: value } });
  }, [setSearchParams]);

  const handleFilterChange = useCallback((key, value) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (!value || value === 'all') next.delete(key);
      else next.set(key, value);
      next.set('page', '1');
      return next;
    });
  }, [setSearchParams]);

  const handlePageChange = useCallback((newPage) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('page', String(newPage));
      return next;
    });
  }, [setSearchParams]);

  const handleOpenReviewDialog = useCallback((session) => {
    if (!rustV2Mode) setReviewNotes(session.review_notes || '');
    setReviewDialog({ open: true, session, scope: reviewScope });
  }, [reviewScope, rustV2Mode]);

  const handleOpenSession = async () => {
    try {
      await openCashSessionMutation.mutateAsync({
        opening_float_amount: parseFloat(openFloat || 0),
      });
      toast.success('Cash session opened');
    } catch (err) {
      toast.error(err.message || 'Failed to open cash session');
    }
  };

  const handleOpenCloseDialog = () => {
    setClosingSessionId(currentSession?.id ?? null);
  };

  const handleCloseSession = async (countedCash) => {
    if (!closingSessionId || closingSessionId !== currentSession?.id) return;
    try {
      await closeCashSessionMutation.mutateAsync({
        sessionId: closingSessionId,
        data: { counted_cash_amount: countedCash },
      });
      toast.success('Session closed');
      setClosingSessionId(null);
    } catch (err) {
      toast.error(err.message || 'Failed to close session');
    }
  };

  const handleSaveReview = async () => {
    const session = reviewDialog.session;
    if (!session) return;
    try {
      await reviewCashSessionMutation.mutateAsync({
        sessionId: session.id,
        data: { review_notes: reviewNotes || null },
      });
      toast.success('Review saved');
      setReviewDialog({ open: false, session: null });
    } catch (err) {
      toast.error(err.message || 'Failed to save review');
    }
  };

  const showMovements = useCallback((session) => {
    setMovementDialog({ session, scope: reviewScope });
  }, [reviewScope]);
  const columns = useMemo(() => createCashSessionColumns({
    canReview,
    onReviewSession: handleOpenReviewDialog,
    onMovements: rustV2Mode ? showMovements : undefined,
  }), [canReview, handleOpenReviewDialog, rustV2Mode, showMovements]);
  const movementSession = movementDialog && movementDialog.scope === reviewScope ? movementDialog.session : null;
  const mayRecoverMovement = canReview && movementSession?.opened_by_user_id === user?.id;

  if (error) {
    return (
      <PageState
        variant="error"
        title="Error Loading Cash Sessions"
        description={error.message}
        action={() => refetch()}
      />
    );
  }

  return (
    <PageShell>
      <CashSessionsHeader
        onBack={() => navigate('/billing')}
        onRefresh={() => {
          refetch();
          refetchCurrent();
        }}
      />

      <div className="space-y-3 p-3 lg:p-5">
        {checkingSession ? (
          <Skeleton className="h-28 rounded-2xl" />
        ) : sessionError ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
            Your current cash session could not be checked.
            <Button size="sm" variant="outline" onClick={() => refetchCurrent()}>Retry</Button>
          </div>
        ) : (
          <CurrentSessionSection
            scope={reviewScope}
            closeCashSessionMutation={closeCashSessionMutation}
            currentSession={currentSession}
            currentTotalsData={currentTotalsData}
            onOpenCloseDialog={handleOpenCloseDialog}
            onOpenSession={handleOpenSession}
            openCashSessionMutation={openCashSessionMutation}
            openFloat={openFloat}
            setOpenFloat={setOpenFloat}
          />
        )}

        <CashSessionsFilters
          flagged={flagged}
          onFilterChange={handleFilterChange}
          onSearchChange={handleSearchChange}
          search={search}
          status={status}
          supportsFlagged
          supportsSearch
        />

        {isLoading && !sessionsData ? (
          <Skeleton className="h-64 rounded-2xl" />
        ) : (
          <CashSessionsList
            columns={columns}
            currentPage={currentPage}
            onPageChange={handlePageChange}
            sessionsData={sessionsData}
            sessions={sessions}
          />
        )}
      </div>

      {closingSessionId && currentSession?.id === closingSessionId && (
        <CloseCashSessionDialog
          drawerCode={currentSession.drawer_code}
          expected={currentTotalsData?.expected_cash_amount == null
            ? 'Unavailable' : formatCurrency(currentTotalsData.expected_cash_amount)}
          isClosing={closeCashSessionMutation.isPending}
          onCloseSession={handleCloseSession}
          onCancel={() => setClosingSessionId(null)}
        />
      )}

      {rustV2Mode && movementSession ? (
        <CashMovementDialog
          key={movementSession.id}
          session={movementSession}
          scope={reviewScope}
          actorId={user?.id}
          mayRecover={mayRecoverMovement}
          mayRecord={mayRecoverMovement && movementSession.status === 'open'}
          onClose={() => setMovementDialog(null)}
        />
      ) : null}
      {rustV2Mode ? (
        canReview && reviewDialog.open && reviewDialog.scope === reviewScope ? (
          <CashSessionReviewDialog
            key={reviewDialog.session.id}
            sessionId={reviewDialog.session.id}
            drawerCode={reviewDialog.session.drawer_code}
            scope={reviewScope}
            onClose={() => setReviewDialog({ open: false, session: null })}
          />
        ) : null
      ) : (
        <LegacyReviewCashSessionDialog
          onSaveReview={handleSaveReview}
          reviewCashSessionMutation={reviewCashSessionMutation}
          reviewDialog={reviewDialog}
          reviewNotes={reviewNotes}
          setReviewDialog={setReviewDialog}
          setReviewNotes={setReviewNotes}
        />
      )}
    </PageShell>
  );
}

function formatCurrency(amount) {
  return GHS_CURRENCY_FORMATTER.format(amount || 0);
}

function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return date.toLocaleString('en-GH', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
