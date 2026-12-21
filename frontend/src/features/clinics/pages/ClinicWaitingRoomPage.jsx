import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import UserPlus from 'lucide-react/dist/esm/icons/user-plus.js';
import { useMemo } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Layout } from '@/components/layout/layout';
import { WaitingRoomQueueContent } from '@/components/visits/WaitingRoomQueue';
import { waitingRoomGroups } from '../waitingRoomGroups';
import { useWaitingRoom } from '@/hooks/useVisitQueries';
import { clinicsApi } from '@/features/clinics/api';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth';
import FacilityRequiredPanel from '@/components/facilities/FacilityRequiredPanel';
import { VisitQueueHeader } from '@/components/visits/VisitQueueHeader';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { canStartIntake } from '@/shared/lib/features';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { keyWith } from '@/shared/lib/queryKeys';

const clinicKeys = {
  detail: (clinicId, scope) => keyWith('clinics', clinicId, scope),
};

export default function ClinicWaitingRoomPage() {
  const { clinicId } = useParams();
  return (
    <Layout>
      <PageShell>
        <ClinicWaitingRoomPanel clinicId={clinicId} standalone />
      </PageShell>
    </Layout>
  );
}

export function ClinicWaitingRoomPanel({ clinicId, clinic: selectedClinic, standalone = false }) {
  const { search: routeSearch } = useLocation();
  const { facilityCode, user } = useAuth();
  const scope = useAuthScope(user);
  const canIntake = canStartIntake(user, 'outpatient')
    && (!isRustV2ApiMode() || user?.accessContext?.features?.includes('patients'));
  const hasSelection = Boolean(clinicId) && selectedClinic?.id === clinicId;
  const targetVisitId = useMemo(
    () => new URLSearchParams(routeSearch).get('visit') || null,
    [routeSearch],
  );

  // Fetch clinic details
  const {
    data: details,
    isLoading: clinicLoading,
    error: clinicError,
    refetch: refetchClinic,
  } = useQuery({
    queryKey: clinicKeys.detail(clinicId, scope),
    queryFn: ({ signal }) => clinicsApi.get(clinicId, { signal }),
    enabled: Boolean(facilityCode) && Boolean(clinicId) && !hasSelection,
  });

  const clinic = hasSelection ? selectedClinic : details;

  // Fetch waiting room queue
  const {
    data: queue,
    isLoading: queueLoading,
    error: queueError,
    refetch,
    isFetching,
  } = useWaitingRoom(clinicId);

  const groups = useMemo(() => waitingRoomGroups(queue), [queue]);

  const counts = [
    ['Visits shown', groups.total],
    ['Waiting', groups.waiting.length],
    ['Called', groups.called.length],
    ['Ready for checkout', groups.readyCheckout.length],
  ];

  return (
    <>
      <VisitQueueHeader
        standalone={standalone}
        title={clinicLoading ? 'Loading...' : `${clinic?.name || 'Clinic'} Waiting Room`}
        description={clinic?.department?.name}
        actions={facilityCode && clinicId && !clinicError ? (
          <>
            {canIntake && clinic?.id === clinicId && (
              <Button asChild size="sm">
                <Link to={`/patients/find-or-register?intent=outpatient&clinic_id=${encodeURIComponent(clinicId)}`}>
                  <UserPlus className="size-4" aria-hidden="true" />
                  Register / Walk-In
                </Link>
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => refetch()}
              disabled={isFetching}
            >
              {isFetching ? <LoadingSpinner className="size-4" /> : <RefreshCw className="size-4" aria-hidden="true" />}
              Refresh
            </Button>
          </>
        ) : null}
      />

      <div className="space-y-4 p-4 sm:p-6">
        {!facilityCode ? <FacilityRequiredPanel /> : clinicError ? (
          <PageState
            variant="error"
            title="Failed to load clinic"
            description={clinicError.message}
            action={() => refetchClinic()}
            fullHeight={false}
            className="min-h-0"
          />
        ) : (
          <>
            {queueError ? null : queueLoading ? (
              <Skeleton className="h-14" />
            ) : (
              <section aria-label="Queue counts" className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b pb-3">
                {counts.map(([label, count]) => (
                  <div key={label} className="flex items-baseline gap-2">
                    <span className="font-mono text-lg font-semibold tabular-nums">{count}</span>
                    <h2 className="text-sm text-muted-foreground">{label}</h2>
                  </div>
                ))}
              </section>
            )}
            <WaitingRoomQueueContent
              key={JSON.stringify([scope, clinicId])}
              groups={groups}
              isLoading={queueLoading}
              error={queueError}
              targetVisitId={targetVisitId}
            />
          </>
        )}
      </div>
    </>
  );
}
