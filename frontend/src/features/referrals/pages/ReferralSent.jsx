import Calendar from 'lucide-react/dist/esm/icons/calendar.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import AlertCircle from 'lucide-react/dist/esm/icons/circle-alert.js';
import Send from 'lucide-react/dist/esm/icons/send.js';
import Eye from 'lucide-react/dist/esm/icons/eye.js';
import CheckCircle from 'lucide-react/dist/esm/icons/circle-check-big.js';
import XCircle from 'lucide-react/dist/esm/icons/circle-x.js';
import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js';
import { useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import { useNavigate } from 'react-router-dom';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { Button } from '@/components/ui/button';
import { ReferralCardHeader, ReferralCounts, ReferralListError, ReferralSearch } from './ReferralListParts';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

import format from 'date-fns/format';
import {
  useReferralsSent,
  useReferralSlaDashboard,
  useReferralSlaState,
} from '@/features/referrals/hooks';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { useListFilters } from '@/shared/hooks/useListFilters';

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

  const acceptanceNotes =
    referral.acceptance_notes ||
    (!isRustV2ApiMode() ? extractAcceptanceNotes(referral.specialist_notes) : '');

  return {
    ...referral,
    patientName,
    patientMrn,
    acceptanceNotes,
  };
};

const statusConfig = {
  draft: {
    label: 'Draft',
    badgeClass: 'bg-muted text-muted-foreground',
    icon: FileText,
    description: 'Not yet submitted',
  },
  pending: {
    label: 'Pending Review',
    badgeClass: 'badge-chronicle-amber',
    icon: Clock,
    description: 'Waiting for specialist response',
  },
  accepted: {
    label: 'Accepted',
    badgeClass: 'badge-chronicle-emerald',
    icon: CheckCircle,
    description: 'Specialist has accepted',
  },
  declined: {
    label: 'Declined',
    badgeClass: 'badge-chronicle-rose',
    icon: XCircle,
    description: 'Specialist declined',
  },
  scheduled: {
    label: 'Scheduled',
    badgeClass: 'badge-chronicle-sky',
    icon: Calendar,
    description: 'Appointment scheduled',
  },
  completed: {
    label: 'Completed',
    badgeClass: 'badge-chronicle-emerald',
    icon: CheckCircle,
    description: 'Consultation completed',
  },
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

const progressionSteps = [
  { key: 'draft', label: 'Created', icon: FileText },
  { key: 'pending', label: 'Submitted', icon: Send },
  { key: 'accepted', label: 'Accepted', icon: CheckCircle },
  { key: 'scheduled', label: 'Scheduled', icon: Calendar },
  { key: 'completed', label: 'Completed', icon: Stethoscope },
];

function getStepIndex(status) {
  if (status === 'declined') return -1;
  const index = progressionSteps.findIndex((step) => step.key === status);
  return index >= 0 ? index : 0;
}

function SentReferralsLoadingState() {
  return (
    <PageShell>
      <PageHeader
        title="Sent Referrals"
        description="Track the status of referrals you've sent to specialists"
      />
      <div className="flex items-center justify-center py-12">
        <div className="text-muted-foreground">Loading referrals…</div>
      </div>
    </PageShell>
  );
}

function SentReferralsHeader({ referralCount, breachedCount }) {
  return (
    <PageHeader
      title="Sent Referrals"
      description="Track the status of referrals you've sent to specialists"
      actions={(
        <ReferralCounts
          referralCount={referralCount}
          breachedCount={breachedCount}
        />
      )}
    />
  );
}

function SentReferralStatusCounts({ statusCounts }) {
  return (
    <dl aria-label="Referrals shown by status" className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
      {Object.entries(statusConfig).map(([status, config]) => (
        <div key={status} className="flex items-baseline gap-1.5">
          <dt className="text-muted-foreground">{config.label}</dt>
          <dd className="font-mono font-semibold tabular-nums">{statusCounts[status] || 0}</dd>
        </div>
      ))}
    </dl>
  );
}

function SentReferralEmptyState({ hasActiveFilters }) {
  return (
    <Card className="bg-card border-border">
      <CardContent className="py-12">
        <div className="text-center text-muted-foreground">
          <Send className="size-12 mx-auto mb-3 opacity-50" />
          <p className="font-heading font-medium">No referrals found</p>
          <p className="text-sm mt-1">
            {hasActiveFilters
              ? 'Try adjusting your search'
              : 'Referrals you send will appear here'}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

function SentReferralBadges({ referral }) {
  const status = statusConfig[referral.status] || statusConfig.draft;
  const urgency = urgencyConfig[referral.urgency] || urgencyConfig.routine;
  const StatusIcon = status.icon;
  const UrgencyIcon = urgency.icon;

  return (
    <>
      <span className={cn('gap-1 inline-flex items-center text-xs px-2 py-0.5 rounded-full', status.badgeClass)}>
        <StatusIcon className="size-3" />
        {status.label}
      </span>
      <span className={cn('gap-1 inline-flex items-center text-xs px-2 py-0.5 rounded-full', urgency.badgeClass)}>
        <UrgencyIcon className="size-3" />
        {urgency.label}
      </span>
    </>
  );
}

function SentReferralProgression({ referral }) {
  if (referral.status === 'declined') {
    return (
      <div className="px-4 py-2 border-t border-border bg-rose-50/50 dark:bg-rose-900/10">
        <div className="flex items-center gap-2">
          <XCircle className="size-4 text-rose-500" />
          <span className="text-sm font-medium text-rose-800 dark:text-rose-300">
            Referral Declined
          </span>
          {referral.decline_reason && (
            <span className="text-sm text-muted-foreground ml-2">
              : {referral.decline_reason.slice(0, 50)}
              {referral.decline_reason.length > 50 ? '...' : ''}
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <ol aria-label="Referral progress" className="flex flex-wrap items-center gap-x-4 gap-y-1 border-y bg-muted/30 px-4 py-2">
      {progressionSteps.map((step, index) => {
        const StepIcon = step.icon;
        const currentIndex = getStepIndex(referral.status);
        return (
          <li
            key={step.key}
            aria-current={index === currentIndex ? 'step' : undefined}
            className={cn(
              'inline-flex items-center gap-1 text-xs text-muted-foreground',
              index <= currentIndex && 'text-emerald-800 dark:text-emerald-300',
              index === currentIndex && 'font-semibold underline underline-offset-4',
            )}
          >
            <StepIcon className="size-3.5" aria-hidden="true" />
            {step.label}
          </li>
        );
      })}
    </ol>
  );
}

function SentReferralStatusPanels({ referral }) {
  return (
    <>
      {referral.status === 'pending' && (
        <p className="flex items-center gap-1.5 text-sm text-amber-900 dark:text-amber-200">
          <Clock className="size-3.5 shrink-0" aria-hidden="true" />
          Awaiting specialist response
        </p>
      )}

      {referral.status === 'accepted' && referral.acceptanceNotes && (
        <div className="bg-[oklch(0.70_0.17_155_/_0.1)] border border-[oklch(0.70_0.17_155_/_0.3)] rounded-lg p-3">
          <p className="text-xs font-heading font-medium text-emerald-900 dark:text-emerald-200 mb-1">
            Specialist Response:
          </p>
          <p className="text-sm text-foreground">
            {referral.acceptanceNotes}
          </p>
        </div>
      )}

      {referral.status === 'declined' && referral.decline_reason && (
        <div className="bg-[oklch(0.65_0.22_15_/_0.1)] border border-[oklch(0.65_0.22_15_/_0.3)] rounded-lg p-3">
          <p className="text-xs font-heading font-medium text-rose-900 dark:text-rose-200 mb-1">
            Decline Reason:
          </p>
          <p className="text-sm text-foreground">{referral.decline_reason}</p>
        </div>
      )}

      {referral.status === 'completed' && (
        <div className="space-y-2">
          {!isRustV2ApiMode() && referral.specialist_notes && (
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
        </div>
      )}
    </>
  );
}

function SentReferralCard({ referral, onViewDetails }) {
  return (
    <Card className="animate-chronicle-enter gap-3 py-4 [overflow-wrap:anywhere]">
      <ReferralCardHeader
        referral={referral}
        action={(
          <Button variant="outline" size="sm" onClick={() => onViewDetails(referral)}>
            <Eye className="size-4" aria-hidden="true" />
            View Details
          </Button>
        )}
      >
        <SentReferralBadges referral={referral} />
      </ReferralCardHeader>
      <SentReferralProgression referral={referral} />
      <CardContent className="space-y-2 px-4">
        <div>
          <p className="text-sm font-heading font-medium text-foreground mb-1 flex items-center gap-1">
            <FileText className="size-3" />
            Reason:
          </p>
          <p className="text-sm text-muted-foreground">{referral.reason}</p>
        </div>

        <SentReferralStatusPanels referral={referral} />

        {referral.updated_at && (
          <div className="font-mono text-xs text-muted-foreground">
            Last updated: {format(new Date(referral.updated_at), 'MMM dd, yyyy HH:mm')}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SentReferralList({ referrals, hasActiveFilters, onViewDetails }) {
  if (referrals.length === 0) {
    return <SentReferralEmptyState hasActiveFilters={hasActiveFilters} />;
  }

  return (
    <div className="space-y-4">
      {referrals.map((referral) => (
        <SentReferralCard
          key={referral.id}
          referral={referral}
          onViewDetails={onViewDetails}
        />
      ))}
    </div>
  );
}

function ReferralDetailStatusBadges({ referral }) {
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <span className={cn('text-xs px-2 py-0.5 rounded-full', statusConfig[referral.status]?.badgeClass)}>
        {statusConfig[referral.status]?.label}
      </span>
      <span className={cn('text-xs px-2 py-0.5 rounded-full', urgencyConfig[referral.urgency]?.badgeClass)}>
        {urgencyConfig[referral.urgency]?.label}
      </span>
    </div>
  );
}

const rustSlaRiskLabels = {
  on_track: 'On track',
  due_soon: 'Due soon',
  breached: 'Breached',
};

function ReferralSlaPanel({ selectedSlaState }) {
  if (!selectedSlaState) {
    return null;
  }

  const rustV2Mode = isRustV2ApiMode();
  const deadlineValue = rustV2Mode ? selectedSlaState.sla_due_at : selectedSlaState.deadline_at;
  const deadline = deadlineValue ? new Date(deadlineValue) : null;
  const hasDeadline = deadline && Number.isFinite(deadline.getTime());
  const riskLabel = rustV2Mode
    ? rustSlaRiskLabels[selectedSlaState.risk_level]
    : selectedSlaState.risk_band;
  const dueInMinutes = selectedSlaState.due_in_minutes;

  return (
    <div className="bg-muted/50 border border-border rounded-lg p-4 space-y-2">
      <h3 className="font-heading font-semibold text-foreground">SLA Status</h3>
      <dl className="grid gap-2 sm:grid-cols-2 text-sm">
        {riskLabel && (
          <div>
            <dt className="inline text-muted-foreground">{rustV2Mode ? 'Risk:' : 'Risk band:'}</dt>{' '}
            <dd className={cn('inline font-semibold text-foreground', !rustV2Mode && 'capitalize')}>{riskLabel}</dd>
          </div>
        )}
        {rustV2Mode ? (
          Number.isFinite(dueInMinutes) && (
            <div>
              <dt className="inline text-muted-foreground">{selectedSlaState.breached ? 'Overdue:' : 'Remaining:'}</dt>{' '}
              <dd className="inline font-semibold text-foreground">
                {dueInMinutes === 0 ? 'Less than 1 min' : `${Math.abs(dueInMinutes)} min`}
              </dd>
            </div>
          )
        ) : (
          <>
            <div>
              <dt className="inline text-muted-foreground">Consumed:</dt>{' '}
              <dd className="inline font-semibold text-foreground">{selectedSlaState.consumed_percent}%</dd>
            </div>
            <div>
              <dt className="inline text-muted-foreground">Remaining:</dt>{' '}
              <dd className="inline font-semibold text-foreground">{selectedSlaState.remaining_hours}h</dd>
            </div>
          </>
        )}
        <div>
          <dt className="inline text-muted-foreground">Deadline:</dt>{' '}
          <dd className="inline font-mono text-foreground">
            {hasDeadline ? (
              <time dateTime={deadline.toISOString()}>{format(deadline, 'MMM dd, yyyy HH:mm')}</time>
            ) : 'n/a'}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function ReferralPatientInfoPanel({ referral }) {
  return (
    <div className="bg-muted border border-border rounded-lg p-4">
      <h3 className="font-heading font-semibold text-foreground mb-3">Patient Information</h3>
      <div className="space-y-2 text-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="text-muted-foreground">Name:</span>
          <span className="font-semibold text-foreground">{referral.patientName}</span>
        </div>
        {referral.patientMrn && (
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span className="text-muted-foreground">MRN:</span>
            <span className="font-mono text-foreground">{referral.patientMrn}</span>
          </div>
        )}
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="text-muted-foreground">Department:</span>
          <span className="capitalize text-foreground">
            {referral.referred_to_department?.replace(/_/g, ' ')}
          </span>
        </div>
        {referral.referred_to_specialty && referral.referred_to_specialty !== referral.referred_to_department && (
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span className="text-muted-foreground">Specialty:</span>
            <span className="text-foreground">{referral.referred_to_specialty}</span>
          </div>
        )}
      </div>
    </div>
  );
}

function ReferralDetailPanel({ referral }) {
  return (
    <div>
      <h3 className="font-heading font-semibold text-foreground mb-3">Referral Details</h3>
      <div className="space-y-3">
        <div>
          <p className="text-sm font-heading font-medium text-muted-foreground mb-1">Reason for Referral:</p>
          <p className="text-sm text-foreground">{referral.reason}</p>
        </div>
        {referral.clinical_summary && (
          <div>
            <p className="text-sm font-heading font-medium text-muted-foreground mb-1">Clinical Summary:</p>
            <p className="text-sm text-foreground whitespace-pre-wrap">{referral.clinical_summary}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function ReferralSpecialistResponsePanel({ referral }) {
  if (!referral.acceptanceNotes && !referral.decline_reason && !referral.specialist_notes) {
    return null;
  }

  return (
    <div>
      <h3 className="font-heading font-semibold text-foreground mb-3">Specialist Response</h3>
      <div className="space-y-3">
        {referral.acceptanceNotes && (
          <div className="bg-[oklch(0.70_0.17_155_/_0.1)] border border-[oklch(0.70_0.17_155_/_0.3)] rounded-lg p-4">
            <p className="text-sm font-heading font-medium text-emerald-900 dark:text-emerald-200 mb-2">Acceptance Notes:</p>
            <p className="text-sm text-foreground">{referral.acceptanceNotes}</p>
          </div>
        )}
        {referral.decline_reason && (
          <div className="bg-[oklch(0.65_0.22_15_/_0.1)] border border-[oklch(0.65_0.22_15_/_0.3)] rounded-lg p-4">
            <p className="text-sm font-heading font-medium text-rose-900 dark:text-rose-200 mb-2">Decline Reason:</p>
            <p className="text-sm text-foreground">{referral.decline_reason}</p>
          </div>
        )}
        {!isRustV2ApiMode() && referral.specialist_notes && (referral.status === 'completed' || !referral.acceptanceNotes) && (
          <div className="bg-[oklch(0.70_0.15_230_/_0.1)] border border-[oklch(0.70_0.15_230_/_0.3)] rounded-lg p-4">
            <p className="text-sm font-heading font-medium text-sky-900 dark:text-sky-200 mb-2">Specialist Notes:</p>
            <p className="text-sm text-foreground whitespace-pre-wrap">{referral.specialist_notes}</p>
          </div>
        )}
        {!isRustV2ApiMode() && referral.recommendations && (
          <div className="bg-[oklch(0.70_0.15_230_/_0.1)] border border-[oklch(0.70_0.15_230_/_0.3)] rounded-lg p-4">
            <p className="text-sm font-heading font-medium text-sky-900 dark:text-sky-200 mb-2">Recommendations:</p>
            <p className="text-sm text-foreground whitespace-pre-wrap">{referral.recommendations}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function ReferralTimelinePanel({ referral }) {
  return (
    <div className="bg-muted border border-border rounded-lg p-4">
      <h3 className="font-heading font-semibold text-foreground mb-3">Timeline</h3>
      <div className="space-y-2 text-sm">
        {referral.created_at && (
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span className="text-muted-foreground">Created:</span>
            <span className="font-mono text-foreground">{format(new Date(referral.created_at), 'MMM dd, yyyy HH:mm')}</span>
          </div>
        )}
        {referral.updated_at && (
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span className="text-muted-foreground">Last Updated:</span>
            <span className="font-mono text-foreground">{format(new Date(referral.updated_at), 'MMM dd, yyyy HH:mm')}</span>
          </div>
        )}
      </div>
    </div>
  );
}

function ReferralDetailDialog({
  isOpen,
  selectedReferral,
  selectedSlaState,
  onOpenChange,
  onReviewResponse,
}) {
  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere] sm:max-w-2xl">
        <DialogHeader className="pr-5 text-left">
          <DialogTitle className="font-display text-xl">
            Referral #{selectedReferral?.referral_number}
          </DialogTitle>
          <DialogDescription>
            {isRustV2ApiMode() ? 'Referral routing and status. Protected responses are reviewed in Patient Chronicle.' : 'Complete referral details and specialist responses'}
          </DialogDescription>
        </DialogHeader>

        {selectedReferral && (
          <div className="space-y-4">
            <ReferralDetailStatusBadges referral={selectedReferral} />
            <ReferralPatientInfoPanel referral={selectedReferral} />
            <ReferralSlaPanel selectedSlaState={selectedSlaState} />
            <ReferralDetailPanel referral={selectedReferral} />
            <ReferralSpecialistResponsePanel referral={selectedReferral} />
            {isRustV2ApiMode() && <Button variant="outline" className="h-auto whitespace-normal" onClick={() => onReviewResponse(selectedReferral)}>Review response in Chronicle</Button>}
            <ReferralTimelinePanel referral={selectedReferral} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

const ReferralSent = () => {
  const navigate = useNavigate();
  const reviewResponse = (referral) => {
    const id = typeof referral.patient === 'string' ? referral.patient : referral.patient?.id;
    if (id && referral.id) navigate(`/patients/${id}?action=referral_response&referral_id=${referral.id}`);
  };
  const { search: searchQuery, updateSearch, hasActiveFilters } = useListFilters();
  const [selectedReferral, setSelectedReferral] = useState(null);
  const [detailDialogOpen, setDetailDialogOpen] = useState(false);

  const { data: sentData, isLoading, isError, isFetching, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = useReferralsSent();
  const { data: slaDashboard } = useReferralSlaDashboard();

  const normalizedReferrals = useMemo(
    () => (sentData?.referrals || []).map(normalizeReferral),
    [sentData?.referrals]
  );

  const filteredReferrals = useMemo(() => {
    return normalizedReferrals.filter((referral) => {
      if (!searchQuery) return true;

      const query = searchQuery.toLowerCase();
      return (
        referral.patientName.toLowerCase().includes(query) ||
        referral.patientMrn.toLowerCase().includes(query) ||
        (referral.referral_number || '').toLowerCase().includes(query) ||
        (referral.referred_to_department || '').toLowerCase().includes(query) ||
        (referral.reason || '').toLowerCase().includes(query)
      );
    });
  }, [normalizedReferrals, searchQuery]);

  const statusCounts = useMemo(() => {
    return filteredReferrals.reduce((acc, referral) => {
      acc[referral.status] = (acc[referral.status] || 0) + 1;
      return acc;
    }, {});
  }, [filteredReferrals]);

  const breachedCount = slaDashboard?.risk_summary?.breached;

  const shouldFetchSelectedSla = Boolean(
    detailDialogOpen &&
    selectedReferral?.id &&
    ['pending', 'accepted', 'scheduled'].includes(selectedReferral?.status)
  );

  const { data: selectedReferralSla } = useReferralSlaState(selectedReferral?.id, {
    enabled: shouldFetchSelectedSla,
  });

  const handleViewDetails = (referral) => {
    setSelectedReferral(referral);
    setDetailDialogOpen(true);
  };

  const selectedSlaState = selectedReferralSla?.sla_state || null;

  if (isLoading) {
    return <SentReferralsLoadingState />;
  }

  return (
    <PageShell>
      <SentReferralsHeader
        referralCount={isError && !sentData ? null : filteredReferrals.length}
        breachedCount={breachedCount}
      />

      <div className="space-y-4 p-4 sm:p-6">
        {(!isError || sentData) && <SentReferralStatusCounts statusCounts={statusCounts} />}

        {isError && <ReferralListError onRetry={refetch} isFetching={isFetching} />}
        <ReferralSearch
          includeDepartment
          searchQuery={searchQuery}
          onSearchChange={updateSearch}
        />

        {(!isError || sentData) && (
          <SentReferralList
            referrals={filteredReferrals}
            hasActiveFilters={hasActiveFilters}
            onViewDetails={handleViewDetails}
          />
        )}
        {hasNextPage && <Button variant="outline" disabled={isFetchingNextPage} onClick={() => fetchNextPage()}>Load more referrals</Button>}

        <ReferralDetailDialog
          isOpen={detailDialogOpen}
          selectedReferral={selectedReferral}
          selectedSlaState={selectedSlaState}
          onOpenChange={setDetailDialogOpen}
          onReviewResponse={reviewResponse}
        />
      </div>
    </PageShell>
  );
};

export default ReferralSent;
