import UserPlus from 'lucide-react/dist/esm/icons/user-plus.js';
import Calendar from 'lucide-react/dist/esm/icons/calendar.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import ClipboardList from 'lucide-react/dist/esm/icons/clipboard-list.js';
import { useId } from 'react';
import { useNavigate } from 'react-router-dom';
import { Layout } from '@/components/layout/layout';
import { canManageAppointments } from '@/features/appointments/access';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import {
  useDashboardModuleGates,
  useDashboardActions,
  useReceptionDashboardLiveUpdates,
  useReceptionistDashboard,
} from '@/features/dashboards/hooks';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { Skeleton } from '@/components/ui/skeleton';

import format from 'date-fns/format';
import { useAuth } from '@/lib/auth';
import { canOpenCareArea } from '@/shared/lib/features';
import { useFallbackPollInterval } from '@/shared/hooks/useNetworkProfile';
import FacilityRequiredPanel from '@/components/facilities/FacilityRequiredPanel';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';

export default function ReceptionistDashboard() {
  const navigate = useNavigate();
  const { facilityCode, user } = useAuth();
  const moduleGate = useDashboardModuleGates({ enabled: Boolean(facilityCode) });
  const canOpenTriage = moduleGate.emergencyEncountersEnabled && canOpenCareArea(user, 'emergency');
  const hasReceptionModules = moduleGate.appointmentsEnabled
    || moduleGate.billingEnabled
    || canOpenTriage
    || moduleGate.patientRegistrationEnabled;
  const dashboardEnabled = Boolean(facilityCode) && moduleGate.hasFeatureMap && hasReceptionModules;
  const { isConnected: isLiveConnected } = useReceptionDashboardLiveUpdates({
    enabled: dashboardEnabled,
  });
  const refetchInterval = useFallbackPollInterval(isLiveConnected ? false : 30_000);

  // Fetch dashboard data with websocket-triggered refresh, polling fallback.
  const {
    data: dashboardData,
    dataUpdatedAt,
    isLoading,
    error,
    refetch,
    isFetching,
  } = useReceptionistDashboard({
    refetchInterval,
    enabled: dashboardEnabled,
  });

  // Action handlers
  const { checkInPatient } = useDashboardActions();
  const nowMs = dataUpdatedAt || Date.parse(dashboardData?.meta?.generated_at);

  if (!facilityCode) {
    return (
      <Layout>
        <PageShell>
          <PageHeader
            title="Reception Dashboard"
          />
          <div className="p-4 sm:p-6">
            <FacilityRequiredPanel />
          </div>
        </PageShell>
      </Layout>
    );
  }

  if (moduleGate.isResolving) {
    return (
      <Layout>
        <PageShell>
          <PageHeader
            title="Reception Dashboard"
          />
          <PageState variant="loading" fullHeight={false} />
        </PageShell>
      </Layout>
    );
  }

  if (!moduleGate.hasFeatureMap) {
    return (
      <Layout>
        <PageShell>
          <PageHeader
            title="Reception Dashboard"
          />
          <PageState
            variant="error"
            title="Feature capabilities unavailable"
            description={moduleGate.error?.message || 'Module entitlements could not be loaded.'}
            action={() => moduleGate.refetch()}
            fullHeight={false}
            className="min-h-0"
          />
        </PageShell>
      </Layout>
    );
  }

  if (!hasReceptionModules) {
    return (
      <Layout>
        <PageShell>
          <PageHeader
            title="Reception Dashboard"
          />
          <PageState
            variant="empty"
            title="Reception modules disabled"
            description="Patient registration, appointments, triage, and billing are not enabled for this deployment."
            fullHeight={false}
            className="min-h-0"
          />
        </PageShell>
      </Layout>
    );
  }

  if (error) {
    return (
      <Layout>
        <PageShell>
          <PageHeader
            title="Reception Dashboard"
          />
          <PageState
            variant="error"
            title="Failed to load dashboard"
            description={error.message}
            action={() => refetch()}
            fullHeight={false}
            className="min-h-0"
          />
        </PageShell>
      </Layout>
    );
  }

  const checkInQueue = dashboardData?.check_in_queue || [];
  const recentRegistrations = dashboardData?.recent_registrations || [];
  const todaysAppointments = dashboardData?.todays_appointments || [];
  const stats = dashboardData?.stats || {};
  const canManage = !isRustV2ApiMode() || canManageAppointments(user);

  return (
    <Layout>
      <PageShell>
        <PageHeader
          title="Reception Dashboard"
          actions={(
            <div className="flex flex-wrap items-center gap-2">
              {moduleGate.patientRegistrationEnabled ? (
                <Button
                  variant="default"
                  size="sm"
                  onClick={() => navigate('/patients/create')}
                >
                  <UserPlus className="size-4 mr-2" />
                  Register Patient
                </Button>
              ) : null}
              {canOpenTriage ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => navigate('/triage')}
                >
                  <ClipboardList className="size-4 mr-2" />
                  Triage Queue
                </Button>
              ) : null}
              <Button
                variant="outline"
                size="icon"
                onClick={() => refetch()}
                disabled={isFetching}
                aria-label="Refresh dashboard"
              >
                {isFetching ? (
                  <LoadingSpinner className="h-4 w-8" aria-hidden="true" />
                ) : (
                  <RefreshCw className="size-4" aria-hidden="true" />
                )}
              </Button>
            </div>
          )}
        />

        <div className="@container/reception space-y-5 p-4 sm:p-5">
          <ReceptionStats
            isLoading={isLoading}
            moduleGate={moduleGate}
            checkInCount={checkInQueue.length}
            recentRegistrationCount={recentRegistrations.length}
            stats={stats}
          />

          {/* Check-In Queue */}
          {moduleGate.appointmentsEnabled ? (
            <CheckInQueueSection
              isLoading={isLoading}
              appointments={checkInQueue}
              nowMs={nowMs}
              checkInPatient={canManage ? checkInPatient : null}
              onViewAppointment={(appointmentId) => navigate(`/appointments/${appointmentId}`)}
            />
          ) : null}

          {/* Today's Appointments */}
          {moduleGate.appointmentsEnabled ? (
            <TodaysAppointmentsSection
              isLoading={isLoading}
              appointments={todaysAppointments}
              onViewAll={() => navigate('/appointments')}
              onViewAppointment={(appointmentId) => navigate(`/appointments/${appointmentId}`)}
            />
          ) : null}

          {/* Recent Registrations */}
          {moduleGate.patientRegistrationEnabled ? (
            <RecentRegistrationsSection
              isLoading={isLoading}
              patients={recentRegistrations}
              moduleGate={moduleGate}
              onScheduleAppointment={canManage ? (patientId) => navigate(`/appointments/create?patient=${patientId}`) : null}
              onViewPatient={(patientId) => navigate(`/patients/${patientId}`)}
            />
          ) : null}
        </div>
      </PageShell>
    </Layout>
  );
}

function ReceptionStats({ isLoading, moduleGate, checkInCount, recentRegistrationCount, stats }) {
  const native = isRustV2ApiMode();
  const entries = [
    moduleGate.appointmentsEnabled && ['Awaiting check-in', checkInCount],
    moduleGate.appointmentsEnabled && ['Checked in', stats.checked_in_count],
    moduleGate.appointmentsEnabled && ["Today's appointments", stats.todays_appointments_count],
    !native && moduleGate.patientRegistrationEnabled && ['New registrations', recentRegistrationCount],
    moduleGate.billingEnabled && [native ? 'Outstanding invoices' : 'Pending payments', stats.pending_payments_count],
  ].filter(Boolean);
  if (!entries.length) return null;

  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border @min-[34rem]/reception:grid-cols-[repeat(auto-fit,minmax(8rem,1fr))]">
      {entries.map(([label, count]) => (
        <div key={label} className="flex flex-col justify-between gap-1 bg-card px-3 py-2.5 only:col-span-full">
          <dt className="text-sm font-medium text-muted-foreground">{label}</dt>
          <dd className="font-display text-2xl tabular-nums">
            {isLoading ? <Skeleton className="h-8 w-12" /> : count ?? '—'}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ReceptionSection({ title, description, isLoading, empty, action, children }) {
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-heading text-lg font-semibold">{title}</h2>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      {isLoading ? (
        <Skeleton className="h-20 rounded-xl" />
      ) : children.length ? (
        <ul className="divide-y rounded-xl border bg-card">{children}</ul>
      ) : (
        <p className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">{empty}</p>
      )}
    </section>
  );
}

function formatDate(value, pattern) {
  return Number.isFinite(Date.parse(value)) ? format(new Date(value), pattern) : null;
}

function PatientIdentity({ name, mrn, record, identityId }) {
  return (
    <div className="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">
      <div id={identityId}>
        <p className="text-sm font-semibold">{name}</p>
        <p className="font-mono text-xs text-muted-foreground">{mrn || 'MRN unavailable'}</p>
      </div>
      {record.phone && <p className="text-xs text-muted-foreground">{record.phone}</p>}
      {record.email && <p className="text-xs text-muted-foreground">{record.email}</p>}
    </div>
  );
}

function CheckInQueueSection({ isLoading, appointments, nowMs, checkInPatient, onViewAppointment }) {
  const identity = useId();
  return (
    <ReceptionSection
      title="Check-In Queue"
      description={isRustV2ApiMode() ? "Counts and queue cover up to 50 appointments today." : null}
      isLoading={isLoading}
      empty="No appointments awaiting check-in in this list."
    >
      {appointments.map((appointment, index) => (
        <li key={appointment.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
          <div className="min-w-20">
            <p className="text-sm font-medium tabular-nums">{formatDate(appointment.start_time, 'h:mm a') || 'Time unavailable'}</p>
            {Date.parse(appointment.start_time) < nowMs && (
              <span className="text-xs text-amber-800 dark:text-amber-300">Past start</span>
            )}
          </div>
          <PatientIdentity identityId={`${identity}-${index}`} name={appointment.patient_name} mrn={appointment.patient_mrn} record={appointment} />
          {(appointment.appointment_type_name || appointment.appointment_type || appointment.practitioner_name) && (
            <div className="min-w-0 flex-1 basis-28 text-sm text-muted-foreground [overflow-wrap:anywhere]">
              <p>{appointment.appointment_type_name || appointment.appointment_type}</p>
              <p>{appointment.practitioner_name}</p>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button aria-describedby={`${identity}-${index}`} size="sm" variant="outline" onClick={() => onViewAppointment(appointment.id)}>View Details</Button>
            {checkInPatient && (
              <Button
                size="sm"
                aria-describedby={`${identity}-${index}`}
                disabled={checkInPatient.isPending || (isRustV2ApiMode() && !appointment.patient_id)}
                onClick={() => checkInPatient.mutate({
                  appointmentId: appointment.id,
                  patientId: appointment.patient_id,
                  clinicId: appointment.clinic_id,
                })}
              >
                Check In
              </Button>
            )}
          </div>
        </li>
      ))}
    </ReceptionSection>
  );
}

function TodaysAppointmentsSection({ isLoading, appointments, onViewAll, onViewAppointment }) {
  return (
    <ReceptionSection
      title="Today's Appointments"
      isLoading={isLoading}
      empty="No appointments scheduled for today."
      action={<Button variant="outline" size="sm" onClick={onViewAll}>View All</Button>}
    >
      {appointments.map((appointment) => (
        <li key={appointment.id}>
          <button
            type="button"
            className="flex w-full flex-wrap items-center gap-3 rounded-lg px-4 py-3 text-left text-sm hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onViewAppointment(appointment.id)}
          >
            <span className="min-w-20 font-medium tabular-nums">{formatDate(appointment.start_time, 'h:mm a') || 'Time unavailable'}</span>
            <span className="min-w-0 flex-1 basis-36 [overflow-wrap:anywhere]">
              <span className="block font-semibold">{appointment.patient_name}</span>
              <span className="block font-mono text-xs text-muted-foreground">{appointment.patient_mrn || 'MRN unavailable'}</span>
            </span>
            <span className="text-muted-foreground [overflow-wrap:anywhere]">{appointment.practitioner_name}</span>
            <span className="rounded-md bg-secondary px-2 py-1 text-xs capitalize text-secondary-foreground">
              {appointment.status?.replace(/[_-]/g, ' ') || 'Status unavailable'}
            </span>
          </button>
        </li>
      ))}
    </ReceptionSection>
  );
}

function RecentRegistrationsSection({ isLoading, patients, moduleGate, onScheduleAppointment, onViewPatient }) {
  const identity = useId();
  return (
    <ReceptionSection
      title={isRustV2ApiMode() ? 'Active Patients' : 'Recent Registrations'}
      description={isRustV2ApiMode() ? 'Up to 10 active patient records.' : 'New patients registered in the last 24 hours'}
      isLoading={isLoading}
      empty="No patient records in this list."
    >
      {patients.map((patient, index) => (
        <li key={patient.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
          <PatientIdentity identityId={`${identity}-${index}`} name={patient.full_name} mrn={patient.mrn} record={patient} />
          {formatDate(patient.created_at, 'MMM d, yyyy h:mm a') && (
            <p className="text-sm text-muted-foreground">Registered {formatDate(patient.created_at, 'MMM d, yyyy h:mm a')}</p>
          )}
          <div className="flex flex-wrap gap-2">
            {moduleGate.patientChronicleEnabled && (
              <Button aria-describedby={`${identity}-${index}`} variant="outline" size="sm" onClick={() => onViewPatient(patient.id)}>View Profile</Button>
            )}
            {moduleGate.appointmentsEnabled && onScheduleAppointment && (
              <Button aria-describedby={`${identity}-${index}`} size="sm" onClick={() => onScheduleAppointment(patient.id)}>Schedule Appointment</Button>
            )}
          </div>
        </li>
      ))}
    </ReceptionSection>
  );
}
