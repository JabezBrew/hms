import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right.js';

import { cn } from '@/lib/utils';

const getStatusColor = (status) => {
  switch (status) {
    case 'completed':
      return 'badge-chronicle-emerald';
    case 'accepted':
    case 'scheduled':
      return 'badge-chronicle-sky';
    case 'pending':
      return 'badge-chronicle-amber';
    case 'declined':
      return 'badge-chronicle-rose';
    default:
      return 'text-muted-foreground bg-muted';
  }
};

export const ReferralContent = ({ referral }) => {
  if (!referral) return null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs text-muted-foreground">
            {referral.referral_number}
          </span>
          {referral.is_urgent && (
            <span className="badge-chronicle-rose gap-1"><AlertTriangle aria-hidden="true" className="size-3.5" />Urgent</span>
          )}
        </div>
        <span className={cn(
          'font-mono text-xs px-2 py-0.5 rounded-full',
          getStatusColor(referral.status)
        )}>
          {referral.status_display}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">
          {referral.referring_department}
        </span>
        <ArrowRight className="size-4 text-muted-foreground" />
        <span className="font-medium text-foreground/90">
          {referral.referred_to_specialty || referral.referred_to_department}
        </span>
        {referral.referred_to_provider && (
          <span className="text-muted-foreground">
            ({referral.referred_to_provider})
          </span>
        )}
      </div>

      {referral.status === 'completed' && referral.specialist_notes ? (
        <div className="border-t border-border pt-2">
          <p className="text-sm font-medium text-foreground mb-1">
            Specialist Notes
          </p>
          <p className="text-sm text-foreground/80 line-clamp-3">
            {referral.specialist_notes}
          </p>
          {referral.recommendations && (
            <>
              <p className="text-sm font-medium text-foreground mt-2 mb-1">
                Recommendations
              </p>
              <p className="text-sm text-foreground/80 line-clamp-2">
                {referral.recommendations}
              </p>
            </>
          )}
        </div>
      ) : referral.reason && (
        <div>
          <p className="text-sm font-medium text-foreground mb-1">
            Reason for Referral
          </p>
          <p className="text-sm text-muted-foreground line-clamp-2">
            {referral.reason}
          </p>
        </div>
      )}

      {referral.status !== 'completed' && referral.questions_for_specialist && (
        <div className="border-t border-border pt-2">
          <p className="text-sm font-medium text-foreground">
            Questions for Specialist
          </p>
          <p className="text-sm text-muted-foreground line-clamp-2 mt-1">
            {referral.questions_for_specialist}
          </p>
        </div>
      )}
    </div>
  );
};
