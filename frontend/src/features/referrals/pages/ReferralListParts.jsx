import format from 'date-fns/format';
import Search from 'lucide-react/dist/esm/icons/search.js';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export function ReferralCounts({ referralCount, breachedCount, waitlistWaitingCount }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm tabular-nums text-muted-foreground">
      {referralCount != null && <span>{referralCount} {referralCount === 1 ? 'referral' : 'referrals'} shown</span>}
      {breachedCount != null && (
        <span className={cn(breachedCount > 0 && 'badge-chronicle-rose')}>
          {breachedCount} SLA breached
        </span>
      )}
      {waitlistWaitingCount != null && <span>{waitlistWaitingCount} Waitlist</span>}
    </div>
  );
}

export function ReferralSearch({ searchQuery, onSearchChange, includeDepartment }) {
  const label = includeDepartment
    ? 'Search loaded referrals by patient name, MRN, referral number, department or reason'
    : 'Search loaded referrals by patient name, MRN, referral number or reason';
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <Input
        type="search"
        aria-label={label}
        title={label}
        placeholder="Search loaded referrals"
        value={searchQuery}
        onChange={(event) => onSearchChange(event.target.value)}
        className="bg-card pl-10"
      />
    </div>
  );
}

export function ReferralListError({ onRetry, isFetching }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm">
      Unable to load referrals.
      <Button type="button" variant="outline" size="sm" disabled={isFetching} onClick={() => onRetry()}>
        Retry
      </Button>
    </div>
  );
}

export function ReferralCardHeader({ referral, children, action }) {
  const department = referral.referred_to_department;
  const specialty = referral.referred_to_specialty;
  return (
    <header className="flex min-w-0 flex-wrap items-start justify-between gap-2 px-4">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="font-heading text-base font-semibold text-foreground">{referral.patientName}</h2>
          {referral.patientMrn && (
            <span className="font-mono text-xs text-muted-foreground">MRN: {referral.patientMrn}</span>
          )}
          {children}
        </div>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-muted-foreground">
          {department && <span className="capitalize">{department.replace(/_/g, ' ')}</span>}
          {specialty && specialty !== department && <span>{specialty}</span>}
          {referral.referral_number && <span className="font-mono text-xs">Referral #{referral.referral_number}</span>}
          {referral.created_at && (
            <time dateTime={referral.created_at}>{format(new Date(referral.created_at), 'MMM dd, yyyy')}</time>
          )}
        </div>
      </div>
      {action}
    </header>
  );
}
