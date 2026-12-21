/* oxlint-disable react-doctor/prefer-useReducer -- These components keep independent UI states; a reducer would add dispatch indirection without a shared transition invariant. */
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import CheckCircle from 'lucide-react/dist/esm/icons/circle-check-big.js';
import XCircle from 'lucide-react/dist/esm/icons/circle-x.js';
import AlertCircle from 'lucide-react/dist/esm/icons/circle-alert.js';
import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js';
import PlayCircle from 'lucide-react/dist/esm/icons/circle-play.js';
import MessageSquare from 'lucide-react/dist/esm/icons/message-square.js';
import { lazy, Suspense, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { getWriteUncertaintySnapshot, subscribeWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ReferralCardHeader, ReferralCounts, ReferralListError, ReferralSearch } from './ReferralListParts';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

import {
  useReferral,
  useReferralInbox,
  useAcceptReferral,
  useDeclineReferral,
  useCompleteReferral,
  useReferralSlaDashboard,
  useClinicWaitlistSummary,
} from '@/features/referrals/hooks';
import { toast } from 'sonner';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { useListFilters } from '@/shared/hooks/useListFilters';
import { useReferralSchedulingAccess } from '../scheduling/useReferralSchedulingAccess';
import { validId } from '../consultations/model';

const ReferralScheduleDialog = lazy(() => import('../scheduling/ReferralScheduleDialog'));

const extractAcceptanceNotes = (specialistNotes = '') => {
  if (typeof specialistNotes !== 'string') {
    return '';
  }

  const marker = '[Acceptance Notes]';
  if (!specialistNotes.startsWith(marker)) {
    return '';
  }

  return specialistNotes
    .slice(marker.length)
    .trim()
    .split('\n\n')[0]
    .trim();
};

const normalizeReferral = (referral) => {
  const patientName = referral.patient_name || [
    referral.patient_details?.first_name,
    referral.patient_details?.last_name,
  ].filter(Boolean).join(' ').trim() || 'Unknown patient';

  const patientMrn =
    referral.patient_mrn ||
    referral.patient_details?.medical_record_number ||
    '';

  const referringProviderName =
    referral.referring_provider_name ||
    [
      referral.referring_provider_details?.first_name,
      referral.referring_provider_details?.last_name,
    ].filter(Boolean).join(' ').trim() ||
    '';

  const acceptanceNotes =
    referral.acceptance_notes ||
    (!isRustV2ApiMode() ? extractAcceptanceNotes(referral.specialist_notes) : '');

  return {
    ...referral,
    patientName,
    patientMrn,
    referringProviderName,
    acceptanceNotes,
  };
};

const statusConfig = {
  draft: { label: 'Draft', badgeClass: 'bg-muted text-muted-foreground' },
  pending: { label: 'Pending Review', badgeClass: 'badge-chronicle-amber' },
  accepted: { label: 'Accepted', badgeClass: 'badge-chronicle-emerald' },
  declined: { label: 'Declined', badgeClass: 'badge-chronicle-rose' },
  scheduled: { label: 'Scheduled', badgeClass: 'badge-chronicle-sky' },
  completed: { label: 'Completed', badgeClass: 'badge-chronicle-emerald' },
};

const urgencyConfig = {
  routine: {
    label: 'Routine',
    badgeClass: 'bg-muted text-muted-foreground',
    icon: Clock,
  },
  urgent: {
    label: 'Urgent',
    badgeClass: 'badge-chronicle-amber',
    icon: AlertCircle,
  },
  emergency: {
    label: 'Emergency',
    badgeClass: 'badge-chronicle-rose',
    icon: AlertCircle,
  },
};

const actionConfig = {
  accept: {
    title: 'Accept Referral',
    description:
      'Accept this referral and add any notes about scheduling or next steps',
    buttonLabel: 'Accept Referral',
    notesLabel: 'Acceptance Notes (Optional)',
    notesPlaceholder:
      'Add notes about scheduling, what the patient should bring, or any pre-visit instructions...',
  },
  decline: {
    title: 'Decline Referral',
    description: 'Decline this referral and provide a reason',
    buttonLabel: 'Decline Referral',
    notesLabel: 'Reason for Declining *',
    notesPlaceholder:
      'Provide a clear reason for declining (e.g., patient needs different specialty, insufficient information, not appropriate for referral)...',
  },
  complete: {
    title: 'Complete Referral',
    description: 'Mark this referral as completed and provide your findings',
    buttonLabel: 'Complete Referral',
    notesLabel: 'Specialist Notes *',
    notesPlaceholder:
      'Document your findings, diagnosis, treatment plan, and any procedures performed...',
  },
};

function ReferralInboxLoadingState() {
  return (
    <PageShell>
      <PageHeader
        title="Referral Inbox"
        description="Review referrals sent to you or your queues"
      />
      <div className="flex items-center justify-center py-12">
        <div className="text-muted-foreground">Loading referrals…</div>
      </div>
    </PageShell>
  );
}

function ReferralInboxHeader({ referralCount, breachedCount, waitlistWaitingCount }) {
  return (
    <PageHeader
      title="Referral Inbox"
      description="Review referrals sent to you or your queues"
      actions={(
        <ReferralCounts
          referralCount={referralCount}
          breachedCount={breachedCount}
          waitlistWaitingCount={waitlistWaitingCount}
        />
      )}
    />
  );
}

function ReferralEmptyState({ hasActiveFilters }) {
  return (
    <Card className="bg-card border-border">
      <CardContent className="py-12">
        <div className="text-center text-muted-foreground">
          <Stethoscope className="size-12 mx-auto mb-3 opacity-50" />
          <p className="font-heading font-medium">No referrals found</p>
          <p className="text-sm mt-1">
            {hasActiveFilters
              ? 'Try adjusting your search'
              : 'Referrals will appear here when sent to your department'}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

function ReferralStatusBadges({ referral }) {
  const status = statusConfig[referral.status] || statusConfig.draft;
  const urgency = urgencyConfig[referral.urgency] || urgencyConfig.routine;
  const UrgencyIcon = urgency.icon;

  return (
    <>
      <span className={cn('text-xs px-2 py-0.5 rounded-full', status.badgeClass)}>
        {status.label}
      </span>
      <span className={cn('gap-1 inline-flex items-center text-xs px-2 py-0.5 rounded-full', urgency.badgeClass)}>
        <UrgencyIcon className="size-3" />
        {urgency.label}
      </span>
    </>
  );
}

function ReferralProviderPanel({ referral }) {
  if (!referral.referringProviderName) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-baseline gap-x-2">
      <p className="text-sm font-medium text-muted-foreground">
        Referring Provider:
      </p>
      <p className="text-sm text-foreground">
        Dr. {referral.referringProviderName}
      </p>
    </div>
  );
}

function ReferralClinicalDetails({ referral }) {
  return (
    <>
      <div>
        <p className="text-sm font-heading font-medium text-foreground mb-1 flex items-center gap-1">
          <FileText className="size-3" />
          Reason for Referral:
        </p>
        <p className="text-sm text-muted-foreground">{referral.reason}</p>
      </div>

      {referral.clinical_summary && (
        <div>
          <p className="text-sm font-heading font-medium text-foreground mb-1">
            Clinical Summary:
          </p>
          <p className="text-sm text-muted-foreground whitespace-pre-wrap">
            {referral.clinical_summary}
          </p>
        </div>
      )}
    </>
  );
}

function ReferralOutcomePanels({ referral }) {
  return (
    <>
      {referral.acceptanceNotes && (
        <div className="bg-[oklch(0.70_0.17_155_/_0.1)] border border-[oklch(0.70_0.17_155_/_0.3)] rounded-lg p-3">
          <p className="text-xs font-heading font-medium text-emerald-900 dark:text-emerald-200 mb-1">
            Acceptance Notes:
          </p>
          <p className="text-sm text-foreground">
            {referral.acceptanceNotes}
          </p>
        </div>
      )}

      {referral.decline_reason && (
        <div className="bg-[oklch(0.65_0.22_15_/_0.1)] border border-[oklch(0.65_0.22_15_/_0.3)] rounded-lg p-3">
          <p className="text-xs font-heading font-medium text-rose-900 dark:text-rose-200 mb-1">
            Decline Reason:
          </p>
          <p className="text-sm text-foreground">{referral.decline_reason}</p>
        </div>
      )}

      {!isRustV2ApiMode() && referral.specialist_notes && (referral.status === 'completed' || !referral.acceptanceNotes) && (
        <div className="bg-[oklch(0.70_0.15_230_/_0.1)] border border-[oklch(0.70_0.15_230_/_0.3)] rounded-lg p-3">
          <p className="text-xs font-heading font-medium text-sky-900 dark:text-sky-200 mb-1">
            Specialist Notes:
          </p>
          <p className="text-sm text-foreground whitespace-pre-wrap">
            {referral.specialist_notes}
          </p>
        </div>
      )}

      {!isRustV2ApiMode() && referral.recommendations && (
        <div className="bg-[oklch(0.70_0.15_230_/_0.1)] border border-[oklch(0.70_0.15_230_/_0.3)] rounded-lg p-3">
          <p className="text-xs font-heading font-medium text-sky-900 dark:text-sky-200 mb-1">
            Recommendations:
          </p>
          <p className="text-sm text-foreground whitespace-pre-wrap">
            {referral.recommendations}
          </p>
        </div>
      )}
    </>
  );
}

function ReferralCardActions({ referral, onStartConsultation, onActionClick, onSchedule }) {
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1 empty:hidden [&_button]:h-auto [&_button]:min-h-9 [&_button]:whitespace-normal">
      {referral.status === 'pending' && (
        <>
          <Button
            onClick={() => onActionClick(referral, 'accept')}
            size="sm"
          >
            <CheckCircle className="size-4" />
            Accept
          </Button>
          <Button
            variant="outline"
            onClick={() => onActionClick(referral, 'decline')}
            className="text-destructive"
            size="sm"
          >
            <XCircle className="size-4" />
            Decline
          </Button>
        </>
      )}
      {referral.status === 'accepted' && (
        <>
          <Button
            onClick={() => onStartConsultation(referral)}
            size="sm"
          >
            <PlayCircle className="size-4" />
            {isRustV2ApiMode() ? 'Review consultation in Chronicle' : 'Start Consultation'}
          </Button>
          <Button
            variant="outline"
            onClick={() => onActionClick(referral, 'complete')}
            size="sm"
          >
            <MessageSquare className="size-4" />
            {isRustV2ApiMode() ? 'Review response in Chronicle' : 'Quick Response'}
          </Button>
        </>
      )}
      {isRustV2ApiMode() && referral.status === 'completed' && (
        <>
          <Button variant="outline" onClick={() => onStartConsultation(referral)}>
            Review consultation in Chronicle
          </Button>
          <Button variant="outline" onClick={() => onActionClick(referral, 'complete')}>
            Review response in Chronicle
          </Button>
        </>
      )}
      {referral.status === 'scheduled' && (
        <>
          <Button
            onClick={() => onStartConsultation(referral)}
            size="sm"
          >
            <Stethoscope className="size-4" />
            {isRustV2ApiMode() ? 'Review consultation in Chronicle' : 'View Patient'}
          </Button>
          <Button
            variant="outline"
            onClick={() => onActionClick(referral, 'complete')}
            size="sm"
          >
            <CheckCircle className="size-4" />
            {isRustV2ApiMode() ? 'Review response in Chronicle' : 'Complete Referral'}
          </Button>
        </>
      )}
      {onSchedule?.canWrite && ['pending', 'accepted'].includes(referral.status) && !referral.scheduled_appointment_id && (
        <Button variant="outline" onClick={event => onSchedule.open(referral, event.currentTarget)}>Schedule appointment</Button>
      )}
      {onSchedule?.canRecover && (!onSchedule.canWrite || !['pending', 'accepted'].includes(referral.status)) && (
        <Button variant="outline" onClick={event => onSchedule.open(referral, event.currentTarget)}>Review original booking</Button>
      )}
    </div>
  );
}

function ReferralCard({ isTarget, referral, onStartConsultation, onActionClick, onSchedule }) {
  return (
    <Card
      data-omni-target={isTarget ? 'true' : undefined}
      className={cn(
        "animate-chronicle-enter gap-3 py-4 [overflow-wrap:anywhere]",
        isTarget && "border-primary/30 bg-primary/5 ring-1 ring-inset ring-primary/30",
      )}
    >
      <ReferralCardHeader referral={referral}>
        <ReferralStatusBadges referral={referral} />
      </ReferralCardHeader>
      <CardContent className="space-y-2 px-4">
        <ReferralProviderPanel referral={referral} />
        <ReferralClinicalDetails referral={referral} />
        <ReferralOutcomePanels referral={referral} />
        <ReferralCardActions
          referral={referral}
          onStartConsultation={onStartConsultation}
          onActionClick={onActionClick}
          onSchedule={onSchedule}
        />
      </CardContent>
    </Card>
  );
}

function ReferralList({
  referrals,
  hasActiveFilters,
  onStartConsultation,
  onActionClick,
  onSchedule,
  targetReferralId,
}) {
  if (referrals.length === 0) {
    return <ReferralEmptyState hasActiveFilters={hasActiveFilters} />;
  }

  return (
    <div className="space-y-4">
      {referrals.map((referral) => (
        <ReferralCard
          key={referral.id}
          isTarget={Boolean(targetReferralId) && String(referral.id) === String(targetReferralId)}
          referral={referral}
          onStartConsultation={onStartConsultation}
          onActionClick={onActionClick}
          onSchedule={onSchedule}
        />
      ))}
    </div>
  );
}

function ReferralActionDialog({
  isOpen,
  selectedReferral,
  currentAction,
  actionNotes,
  recommendations,
  isPending,
  onOpenChange,
  onActionNotesChange,
  onRecommendationsChange,
  onSubmit,
}) {
  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere] sm:max-w-2xl">
        <DialogHeader className="pr-5 text-left">
          <DialogTitle className="font-display text-xl">{actionConfig[currentAction]?.title}</DialogTitle>
          <DialogDescription>
            {actionConfig[currentAction]?.description}
          </DialogDescription>
        </DialogHeader>

        {selectedReferral && (
          <div className="space-y-4">
            <div className="space-y-2 rounded-lg border bg-muted/50 p-3 text-sm">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="font-semibold">{selectedReferral.patientName}</span>
                {selectedReferral.patientMrn && (
                  <span className="font-mono text-xs">MRN: {selectedReferral.patientMrn}</span>
                )}
                <span className="font-mono text-xs text-muted-foreground">Referral #{selectedReferral.referral_number}</span>
              </div>
              <p><span className="font-medium">Reason</span> {selectedReferral.reason}</p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="action_notes" className="font-heading">
                {actionConfig[currentAction]?.notesLabel}
              </Label>
              <Textarea
                id="action_notes"
                placeholder={actionConfig[currentAction]?.notesPlaceholder}
                value={actionNotes}
                onChange={(e) => onActionNotesChange(e.target.value)}
                className="min-h-[120px] bg-background border-border"
              />
            </div>

            {currentAction === 'complete' && (
              <div className="space-y-2">
                <Label htmlFor="recommendations" className="font-heading">
                  Recommendations for Referring Provider (Optional)
                </Label>
                <Textarea
                  id="recommendations"
                  placeholder="Follow-up care, medication adjustments, further testing needed, etc..."
                  value={recommendations}
                  onChange={(e) => onRecommendationsChange(e.target.value)}
                  className="min-h-[100px] bg-background border-border"
                />
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isPending}
          >
            Cancel
          </Button>
          <Button
            onClick={onSubmit}
            disabled={isPending}
            variant={currentAction === 'decline' ? 'destructive' : 'default'}
          >
            {isPending ? 'Processing...' : actionConfig[currentAction]?.buttonLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * ReferralInbox - Received referrals management for specialists
 */
const ReferralInbox = () => {
  const navigate = useNavigate();
  const { search: routeSearch } = useLocation();
  const routeSearchParams = useMemo(() => new URLSearchParams(routeSearch), [routeSearch]);
  const targetReferralId = routeSearchParams.get('referral') || '';
  const { search: searchQuery, updateSearch, hasActiveFilters } = useListFilters();
  const [selectedReferral, setSelectedReferral] = useState(null);
  const [actionDialogOpen, setActionDialogOpen] = useState(false);
  const [currentAction, setCurrentAction] = useState(null);
  const [actionNotes, setActionNotes] = useState('');
  const [recommendations, setRecommendations] = useState('');
  const [scheduleTarget, setScheduleTarget] = useState(null);
  const scheduleAccess = useReferralSchedulingAccess();
  const scheduleScope = scheduleAccess?.scope;
  const writeReview = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const canRecoverBooking = writeReview.entries.some(entry => entry.operation === 'POST /api/v2/patients/:workflow');
  useLayoutEffect(() => {
    if (scheduleTarget && scheduleTarget.scope !== scheduleScope) setScheduleTarget(null);
  }, [scheduleScope, scheduleTarget]);

  const { data: inboxData, isLoading, isError, isFetching, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = useReferralInbox();
  const { data: targetReferralData } = useReferral(targetReferralId, {
    enabled: Boolean(targetReferralId),
    mailbox: 'inbox',
  });
  const { data: slaDashboard } = useReferralSlaDashboard();
  const showWaitlistSummary = !isRustV2ApiMode();
  const { data: waitlistSummary } = useClinicWaitlistSummary({ enabled: showWaitlistSummary });
  const acceptReferral = useAcceptReferral();
  const declineReferral = useDeclineReferral();
  const completeReferral = useCompleteReferral();

  const normalizedReferrals = useMemo(
    () => (inboxData?.referrals || []).map(normalizeReferral),
    [inboxData?.referrals]
  );
  const normalizedTargetReferral = useMemo(
    () => (targetReferralData ? normalizeReferral(targetReferralData) : null),
    [targetReferralData]
  );

  const displayedReferrals = useMemo(() => {
    const filtered = normalizedReferrals.filter((referral) => {
      if (!searchQuery) return true;

      const query = searchQuery.toLowerCase();
      return (
        referral.patientName.toLowerCase().includes(query) ||
        referral.patientMrn.toLowerCase().includes(query) ||
        (referral.referral_number || '').toLowerCase().includes(query) ||
        (referral.reason || '').toLowerCase().includes(query)
      );
    });
    if (
      normalizedTargetReferral &&
      !filtered.some((referral) => String(referral.id) === String(normalizedTargetReferral.id))
    ) {
      return [normalizedTargetReferral, ...filtered];
    }
    return filtered;
  }, [normalizedReferrals, normalizedTargetReferral, searchQuery]);

  const waitlistWaitingCount = useMemo(() => {
    if (!showWaitlistSummary) return null;
    const rows = waitlistSummary?.rows || [];
    return rows.reduce((total, row) => total + (row?.total || 0), 0);
  }, [showWaitlistSummary, waitlistSummary?.rows]);

  const breachedCount = slaDashboard?.risk_summary?.breached;

  const handleSchedule = (referral, trigger) => {
    const patientId = typeof referral.patient === 'string' ? referral.patient : referral.patient?.id;
    if (!scheduleScope || !validId(referral.id) || !validId(patientId)) return;
    setScheduleTarget({ id: referral.id, patientId, scope: scheduleScope, trigger });
  };

  const handleStartConsultation = (referral) => {
    const patientId = typeof referral.patient === 'string' ? referral.patient : referral.patient?.id;
    if (!patientId || (isRustV2ApiMode() && !referral.id)) {
      toast.error('Unable to navigate', { description: 'Patient ID not found' });
      return;
    }
    navigate(isRustV2ApiMode() ? `/patients/${patientId}/chronicle?action=consultation&referral_id=${referral.id}` : `/patients/${patientId}?action=add_note&referral_id=${referral.id}`);
  };

  const handleActionClick = (referral, action) => {
    if (isRustV2ApiMode() && action === 'complete') {
      const patientId = typeof referral.patient === 'string' ? referral.patient : referral.patient?.id;
      if (!patientId || !referral.id) { toast.error('The exact patient and referral are required.'); return; }
      navigate(`/patients/${patientId}?action=referral_response&referral_id=${referral.id}`);
      return;
    }
    setSelectedReferral(referral);
    setCurrentAction(action);
    setActionNotes('');
    setRecommendations('');
    setActionDialogOpen(true);
  };

  const handleActionSubmit = async () => {
    if (!selectedReferral) return;

    try {
      switch (currentAction) {
        case 'accept':
          await acceptReferral.mutateAsync({
            id: selectedReferral.id,
            acceptanceNotes: actionNotes,
          });
          toast.success('Referral accepted', {
            description: `Referral #${selectedReferral.referral_number} has been accepted`,
          });
          break;

        case 'decline':
          if (!actionNotes || actionNotes.trim() === '') {
            toast.error('Please provide a reason for declining');
            return;
          }
          await declineReferral.mutateAsync({
            id: selectedReferral.id,
            declineReason: actionNotes,
          });
          toast.success('Referral declined', {
            description: `Referral #${selectedReferral.referral_number} has been declined`,
          });
          break;

        case 'complete':
          if (!actionNotes || actionNotes.trim() === '') {
            toast.error('Please provide specialist notes');
            return;
          }
          await completeReferral.mutateAsync({
            id: selectedReferral.id,
            specialistNotes: actionNotes,
            recommendations,
          });
          toast.success('Referral completed', {
            description: `Referral #${selectedReferral.referral_number} has been completed`,
          });
          break;

        default:
          break;
      }

      setActionDialogOpen(false);
      setSelectedReferral(null);
      setCurrentAction(null);
    } catch (error) {
      toast.error('Action failed', {
        description: error.message || 'Please try again',
      });
    }
  };

  const actionPending =
    acceptReferral.isPending ||
    declineReferral.isPending ||
    completeReferral.isPending;

  if (isLoading) {
    return <ReferralInboxLoadingState />;
  }

  return (
    <PageShell>
      <ReferralInboxHeader
        referralCount={isError && !inboxData && !normalizedTargetReferral ? null : displayedReferrals.length}
        breachedCount={breachedCount}
        waitlistWaitingCount={waitlistWaitingCount}
      />

      <div className="space-y-4 p-4 sm:p-6">
        {isError && <ReferralListError onRetry={refetch} isFetching={isFetching} />}
        <ReferralSearch
          searchQuery={searchQuery}
          onSearchChange={updateSearch}
        />

        {(!isError || inboxData || normalizedTargetReferral) && (
          <ReferralList
            referrals={displayedReferrals}
            hasActiveFilters={hasActiveFilters}
            onStartConsultation={handleStartConsultation}
            onActionClick={handleActionClick}
            onSchedule={scheduleAccess ? { open: handleSchedule, canWrite: scheduleAccess.canWrite, canRecover: canRecoverBooking } : undefined}
            targetReferralId={targetReferralId}
          />
        )}
        {hasNextPage && <Button variant="outline" disabled={isFetchingNextPage} onClick={() => fetchNextPage()}>Load more referrals</Button>}
        {scheduleTarget && scheduleTarget.scope === scheduleScope && (
          <Suspense fallback={<p role="status">Loading referral scheduling…</p>}>
            <ReferralScheduleDialog target={scheduleTarget} access={scheduleAccess} onClose={() => setScheduleTarget(null)} />
          </Suspense>
        )}

        <ReferralActionDialog
          isOpen={actionDialogOpen}
          selectedReferral={selectedReferral}
          currentAction={currentAction}
          actionNotes={actionNotes}
          recommendations={recommendations}
          isPending={actionPending}
          onOpenChange={setActionDialogOpen}
          onActionNotesChange={setActionNotes}
          onRecommendationsChange={setRecommendations}
          onSubmit={handleActionSubmit}
        />
      </div>
    </PageShell>
  );
};

export default ReferralInbox;
