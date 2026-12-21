import Ban from 'lucide-react/dist/esm/icons/ban.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';

import { Button } from '@/components/ui/button';
import { PageHeader } from '@/shared/components/page/PageHeader';

export function AvailabilityHeader({
  isDoctor,
  canMutate,
  stats,
  onCreateAvailability,
  onCreateBlockedTime,
}) {
  return (
    <PageHeader
      title={isDoctor ? 'My Availability' : 'Practitioner Availability'}
      description={canMutate ? (
        <span className="flex flex-wrap gap-x-5 gap-y-1 tabular-nums">
          <span>Active rules {stats.activeSchedules} of {stats.totalSchedules}</span>
          <span>Active blocks {stats.activeBlocks} of {stats.totalBlocks}</span>
        </span>
      ) : 'This calendar is read-only. Availability rule and blocked-time management is not available in this deployment.'}
      actions={canMutate ? (
        <>
          <Button variant="outline" onClick={onCreateBlockedTime}>
            <Ban className="size-4" />
            Block Time
          </Button>
          <Button onClick={onCreateAvailability}>
            <Plus className="size-4" />
            New Rule
          </Button>
        </>
      ) : null}
    />
  );
}
