import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right.js';
import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { canStartIntake } from '@/shared/lib/features';
import { useAuth } from '@/lib/auth';
import { useDashboardModuleGates } from '@/features/dashboards/hooks';
import { useWaitingRoom } from '@/hooks/useVisitQueries';
import { useClinics } from '@/hooks/useOrganization';
import { normalizeApiResults } from '@/lib/utils';

import {
  CareAreaEmptyState,
  CareAreaScaffold,
} from '../components/CareAreaScaffold';
import {
  CareAreaSection,
  OutpatientVisitTable,
} from '../components/CareAreaWorkTables';

export default function OutpatientCareAreaPage() {
  const moduleGate = useDashboardModuleGates();
  const { user } = useAuth();
  const canIntake = canStartIntake(user, 'outpatient');
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    data: clinicsData,
    isLoading,
    error,
    refetch,
  } = useClinics({ is_active: true });
  const clinics = normalizeApiResults(clinicsData);
  const selectedClinicId = searchParams.get('clinic') ?? clinics[0]?.id;
  const selectedClinic = useMemo(
    () => clinics.find((clinic) => String(clinic.id) === String(selectedClinicId)) ?? null,
    [clinics, selectedClinicId],
  );
  const waitingRoomHref = selectedClinic ? `/clinics/${selectedClinic.id}/waiting-room` : null;
  const intakeHref = canIntake && selectedClinic && moduleGate.patientRegistrationEnabled && moduleGate.patientChronicleEnabled
    ? `/patients/find-or-register?intent=outpatient&clinic_id=${selectedClinic.id}`
    : null;
  const {
    data: queue = [],
    isLoading: isQueueLoading,
    error: queueError,
    refetch: refetchQueue,
  } = useWaitingRoom(selectedClinic?.id, {
    enabled: !error && Boolean(selectedClinic?.id),
  });

  const handleClinicChange = (clinicId) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (clinicId) {
        next.set('clinic', clinicId);
      } else {
        next.delete('clinic');
      }
      return next;
    }, { replace: true });
  };

  return (
    <CareAreaScaffold
      title="Outpatient"
      description="Clinic sessions and waiting-room patient flow"
      breadcrumb={{ label: 'Outpatient', path: '/care-areas/outpatient' }}
      actions={moduleGate.appointmentsEnabled ? (
        <Button asChild size="sm" variant="outline">
          <Link to="/appointments">Schedule</Link>
        </Button>
      ) : null}
    >
      {isLoading ? (
        <CareAreaEmptyState
          title="Loading clinics"
          description="Clinic access is being resolved."
        />
      ) : error ? (
        <CareAreaEmptyState
          title="Unable to load clinics"
          description={error.message || 'Clinic metadata could not be loaded.'}
        />
      ) : clinics.length === 0 ? (
        <CareAreaEmptyState
          title="No active clinics"
          description="Active outpatient clinics will appear here."
        />
      ) : null}

      {!isLoading && !error && clinics.length > 0 ? (
        <CareAreaSection
          title={clinics.length === 1 && selectedClinic ? selectedClinic.name || 'Clinic Queue' : 'Clinic Queue'}
          action={(
            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
              {clinics.length > 1 || !selectedClinic ? (
                <Select value={selectedClinic?.id || ''} onValueChange={handleClinicChange}>
                  <SelectTrigger aria-label="Clinic" className="h-9 w-64 max-w-full text-sm">
                    <SelectValue placeholder="Select clinic" />
                  </SelectTrigger>
                  <SelectContent>
                    {clinics.map((clinic) => (
                      <SelectItem key={clinic.id} value={clinic.id}>
                        {clinic.name || clinic.code || 'Clinic'}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : null}
              {waitingRoomHref ? (
                <Button asChild size="sm" variant="outline">
                  <Link to={waitingRoomHref}>Waiting room</Link>
                </Button>
              ) : null}
              {intakeHref ? (
                <Button asChild size="sm">
                  <Link to={intakeHref}>Find or register</Link>
                </Button>
              ) : null}
            </div>
          )}
        >
          {!selectedClinic ? (
            <p className="px-4 py-8 text-sm text-muted-foreground">The requested clinic is unavailable. Select a clinic to continue.</p>
          ) : isQueueLoading ? (
            <p className="px-4 py-8 text-sm text-muted-foreground">Loading clinic queue</p>
          ) : queueError ? (
            <div className="space-y-3 px-4 py-6">
              <p className="text-sm text-muted-foreground">{queueError.message || 'Clinic queue could not be loaded.'}</p>
              <Button type="button" variant="outline" size="sm" onClick={() => refetchQueue()}>
                Retry
              </Button>
            </div>
          ) : (
            <OutpatientVisitTable
              visits={queue}
              clinicName={selectedClinic?.name || selectedClinic?.code || 'Clinic'}
              waitingRoomHref={waitingRoomHref}
            />
          )}
        </CareAreaSection>
      ) : null}

      {!isLoading && !error && clinics.length > 1 ? (
        <CareAreaSection title="Waiting rooms">
          <nav
            aria-label="Clinic waiting rooms"
            className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-x-5 gap-y-1 p-2"
          >
            {clinics.map((clinic) => (
              <Link
                key={clinic.id}
                to={`/clinics/${clinic.id}/waiting-room`}
                aria-label={`Waiting room ${clinic.name || clinic.code || 'Clinic'}`}
                className="flex min-w-0 items-center justify-between gap-2 rounded-md px-2 py-2 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
                  {clinic.name || 'Clinic'}
                  <span className="block text-xs font-normal text-muted-foreground">
                    {[clinic.code, clinic.department?.name || clinic.department_name].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </Link>
            ))}
          </nav>
        </CareAreaSection>
      ) : null}

      {error ? (
        <Button type="button" variant="outline" size="sm" onClick={() => refetch()}>
          Retry
        </Button>
      ) : null}
    </CareAreaScaffold>
  );
}
