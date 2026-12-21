import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import Users from 'lucide-react/dist/esm/icons/users.js';
import Phone from 'lucide-react/dist/esm/icons/phone.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js';
import { useMemo } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Layout } from '@/components/layout/layout';
import { StatCard, DashboardSection, DashboardGrid } from '@/components/dashboard';
import { WaitingRoomQueueContent } from '@/components/visits/WaitingRoomQueue';
import { waitingRoomGroups } from '../waitingRoomGroups';
import { useWaitingRoom } from '@/hooks/useVisitQueries';
import { clinicsApi } from '@/features/clinics/api';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth';
import FacilityRequiredPanel from '@/components/facilities/FacilityRequiredPanel';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { keyWith } from '@/shared/lib/queryKeys';

const clinicKeys = {
  detail: (clinicId) => keyWith('clinics', clinicId),
};

export default function ClinicWaitingRoomPage() {
  const { clinicId } = useParams();
  const { search: routeSearch } = useLocation();
  const { facilityCode } = useAuth();
  const targetVisitId = useMemo(
    () => new URLSearchParams(routeSearch).get('visit') || null,
    [routeSearch],
  );

  // Fetch clinic details
  const {
    data: clinic,
    isLoading: clinicLoading,
    error: clinicError,
  } = useQuery({
    queryKey: clinicKeys.detail(clinicId),
    queryFn: ({ signal }) => clinicsApi.get(clinicId, { signal }),
    enabled: Boolean(facilityCode) && Boolean(clinicId),
  });

  // Fetch waiting room queue
  const {
    data: queue,
    isLoading: queueLoading,
    error: queueError,
    refetch,
    isFetching,
  } = useWaitingRoom(clinicId);

  const groups = useMemo(() => waitingRoomGroups(queue), [queue]);

  if (!facilityCode) {
    return (
      <Layout>
        <PageShell>
          <PageHeader
            title={clinicLoading ? 'Loading...' : `${clinic?.name || 'Clinic'} Waiting Room`}
            description={clinic?.department?.name || 'Outpatient Clinic'}
            actions={(
              <Button
                variant="outline"
                size="icon"
                onClick={() => refetch()}
                disabled={isFetching}
              >
                {isFetching ? (
                  <LoadingSpinner className="h-4 w-8" />
                ) : (
                  <RefreshCw className="size-4" />
                )}
              </Button>
            )}
          />
          <div className="p-4 sm:p-6">
            <FacilityRequiredPanel />
          </div>
        </PageShell>
      </Layout>
    );
  }

  if (clinicError) {
    return (
      <Layout>
        <PageShell>
          <PageHeader
            title={clinicLoading ? 'Loading...' : `${clinic?.name || 'Clinic'} Waiting Room`}
            description={clinic?.department?.name || 'Outpatient Clinic'}
            actions={(
              <Button
                variant="outline"
                size="icon"
                onClick={() => refetch()}
                disabled={isFetching}
              >
                {isFetching ? (
                  <LoadingSpinner className="h-4 w-8" />
                ) : (
                  <RefreshCw className="size-4" />
                )}
              </Button>
            )}
          />
          <PageState
            variant="error"
            title="Failed to load clinic"
            description={clinicError.message}
            action={() => refetch()}
            fullHeight={false}
            className="min-h-0"
          />
        </PageShell>
      </Layout>
    );
  }

  return (
    <Layout>
      <PageShell>
        <PageHeader
          title={clinicLoading ? 'Loading...' : `${clinic?.name || 'Clinic'} Waiting Room`}
          description={clinic?.department?.name || 'Outpatient Clinic'}
          actions={(
            <Button
              variant="outline"
              size="icon"
              onClick={() => refetch()}
              disabled={isFetching}
            >
              {isFetching ? (
                <LoadingSpinner className="h-4 w-8" />
              ) : (
                <RefreshCw className="size-4" />
              )}
            </Button>
          )}
        />

        <div className="p-4 sm:p-6 space-y-6 sm:space-y-8">
          {/* Statistics */}
          {queueError ? null : queueLoading ? (
            <DashboardGrid columns="4">
              {[...Array(4)].map((_, i) => (
                <Skeleton key={i} className="h-32" />
              ))}
            </DashboardGrid>
          ) : (
            <DashboardGrid columns="4">
              <StatCard
                title="Visits shown"
                value={groups.total}
                subtitle="Waiting, called and ready for checkout"
                icon={Users}
                color="sky"
              />
              <StatCard
                title="Waiting"
                value={groups.waiting.length}
                subtitle="Ready to be called"
                icon={Clock}
                color="amber"
              />
              <StatCard
                title="Called"
                value={groups.called.length}
                subtitle="Awaiting consultation"
                icon={Phone}
                color="emerald"
              />
              <StatCard
                title="Ready for checkout"
                value={groups.readyCheckout.length}
                subtitle="Awaiting front-desk closeout"
                icon={Stethoscope}
                color="emerald"
              />
            </DashboardGrid>
          )}

          {/* Waiting Room Queue */}
          <DashboardSection
            title="Patient Queue"
            subtitle="Patients in order of check-in"
          >
            <WaitingRoomQueueContent
              groups={groups}
              isLoading={queueLoading}
              error={queueError}
              showActions={true}
              targetVisitId={targetVisitId}
            />
          </DashboardSection>
        </div>
      </PageShell>
    </Layout>
  );
}
