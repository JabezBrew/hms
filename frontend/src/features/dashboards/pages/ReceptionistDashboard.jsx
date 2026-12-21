import UserPlus from 'lucide-react/dist/esm/icons/user-plus.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import ClipboardList from 'lucide-react/dist/esm/icons/clipboard-list.js';
import { lazy, Suspense, useId, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Layout } from '@/components/layout/layout';
import { canManageAppointments, canReadAppointments } from '@/features/appointments/access';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import {
  useDashboardModuleGates,
  useDashboardActions,
  useReceptionDashboardLiveUpdates,
  useReceptionistDashboard,
} from '@/features/dashboards/hooks';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { useUrlEnumParam } from '@/shared/hooks/useUrlEnumParam';

import format from 'date-fns/format';
import { useAuth } from '@/lib/auth';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { userHasCapability } from '@/shared/lib/access';
import { useFallbackPollInterval } from '@/shared/hooks/useNetworkProfile';
import FacilityRequiredPanel from '@/components/facilities/FacilityRequiredPanel';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';

const RECEPTION_META = {
  title: 'Reception Dashboard',
  breadcrumbs: [{ label: 'Reception', path: '/dashboards/reception' }],
};
const OutpatientQueue = lazy(() => import('@/features/care-areas/components/OutpatientQueue'));
const RECEPTION_TABS = ['arrivals', 'waiting-room'];

function receptionAccess(user, gates) {
  if (!isRustV2ApiMode()) return gates;
  const services = user?.accessContext?.features || [];
  const demographics = userHasCapability(user, 'patient.demographics.view')
    && user?.accessContext?.patient_visibility?.includes('demographics');
  return {
    ...gates,
    patientRegistrationEnabled: Boolean(gates.patientRegistrationEnabled && services.includes('patients') && demographics),
    appointmentsEnabled: Boolean(gates.appointmentsEnabled && canReadAppointments(user)),
    billingEnabled: Boolean(gates.billingEnabled && canAccessPath(user, '/billing')),
  };
}

export default function ReceptionistDashboard() {
  const [clinicPage, setClinicPage] = useState(null);
  const pageMeta = usePageMeta(RECEPTION_META);
  const navigate = useNavigate();
  const { facilityCode, user } = useAuth();
  const gates = useDashboardModuleGates({ enabled: Boolean(facilityCode) });
  const moduleGate = receptionAccess(user, gates);
  const [tab, setTab] = useUrlEnumParam({ param: 'tab', values: RECEPTION_TABS, defaultValue: 'arrivals' });
  const canRegister = moduleGate.patientRegistrationEnabled && (!isRustV2ApiMode() || userHasCapability(user, 'patient.create'));
  const canOpenTriage = moduleGate.emergencyEncountersEnabled && canAccessPath(user, '/triage');
  const hasReceptionModules = moduleGate.appointmentsEnabled
    || moduleGate.billingEnabled
    || canOpenTriage
    || moduleGate.patientRegistrationEnabled;
  const dashboardEnabled = Boolean(facilityCode) && moduleGate.hasFeatureMap && hasReceptionModules;
  const showTabs = isRustV2ApiMode() && dashboardEnabled && moduleGate.appointmentsEnabled && moduleGate.outpatientEncountersEnabled;
  const waitingRoom = showTabs && tab === 'waiting-room';
  const showArrivals = dashboardEnabled && !waitingRoom;
  const { isConnected: isLiveConnected } = useReceptionDashboardLiveUpdates({
    enabled: showArrivals,
  });
  const refetchInterval = useFallbackPollInterval(isLiveConnected ? false : 30_000);

  // Fetch dashboard data with websocket-triggered refresh, polling fallback.
  const dashboard = useReceptionistDashboard({
    refetchInterval,
    enabled: showArrivals,
    reads: {
      appointments: moduleGate.appointmentsEnabled,
      patients: moduleGate.patientRegistrationEnabled,
      billing: moduleGate.billingEnabled,
    },
  });

  const { checkInPatient } = useDashboardActions();
  const { isFetching, error, refetch } = dashboard;

  const actions = dashboardEnabled && (
    <>
      {canRegister && !waitingRoom && (
        <Button onClick={() => navigate('/patients/find-or-register')}>
          <UserPlus aria-hidden="true" />
          Register Patient
        </Button>
      )}
      {canOpenTriage && (
        <Button variant="outline" onClick={() => navigate('/triage')}>
          <ClipboardList aria-hidden="true" />
          Triage Queue
        </Button>
      )}
      {!waitingRoom && !error && (
        <Button
          variant="outline"
          size="icon"
          className="size-10"
          onClick={() => refetch()}
          disabled={isFetching}
          aria-label="Refresh dashboard"
        >
          {isFetching ? <LoadingSpinner className="h-4 w-8" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
        </Button>
      )}
    </>
  );

  const arrivals = (
    <ReceptionContent
      facilityCode={facilityCode}
      moduleGate={moduleGate}
      hasReceptionModules={hasReceptionModules}
      dashboard={dashboard}
      checkInPatient={checkInPatient}
      canManage={!isRustV2ApiMode() || canManageAppointments(user)}
    />
  );

  return (
    <Layout>
      <PageShell>
        {pageMeta}
        <PageHeader title={RECEPTION_META.title} actions={actions} />
        {showTabs ? (
          <Tabs value={tab} onValueChange={setTab} activationMode="manual">
            <div className="px-4 pt-3 sm:px-6">
              <TabsList aria-label="Reception">
                <TabsTrigger value="arrivals">Today’s arrivals</TabsTrigger>
                <TabsTrigger value="waiting-room">Waiting rooms</TabsTrigger>
              </TabsList>
            </div>
            <TabsContent value="arrivals">{arrivals}</TabsContent>
            <TabsContent value="waiting-room" className="min-w-0 px-4 py-2 sm:px-6">
              <Suspense fallback={<PageState variant="loading" title="Loading waiting rooms" fullHeight={false} />}>
                <OutpatientQueue page={clinicPage} onPageChange={setClinicPage} />
              </Suspense>
            </TabsContent>
          </Tabs>
        ) : arrivals}
      </PageShell>
    </Layout>
  );
}

function ReceptionContent({
  facilityCode, moduleGate, hasReceptionModules, dashboard, checkInPatient, canManage,
}) {
  const navigate = useNavigate();
  const { data: dashboardData, dataUpdatedAt, isLoading, isFetching, error, refetch } = dashboard;
  if (!facilityCode) return <FacilityRequiredPanel className="p-4 sm:p-6" />;
  if (moduleGate.isResolving || isLoading || dashboard.isPlaceholderData) {
    return <PageState variant="loading" title="Loading reception dashboard" fullHeight={false} />;
  }
  if (!moduleGate.hasFeatureMap) {
    return (
      <PageState
        variant="error"
        title="Reception tools unavailable"
        description="We couldn’t check which tools are available at your facility."
        action={() => moduleGate.refetch()}
        fullHeight={false}
      />
    );
  }
  if (!hasReceptionModules) {
    return (
      <PageState
        variant="empty"
        title="Reception tools disabled"
        description="Registration, appointments, triage and billing are disabled at your facility."
        fullHeight={false}
      />
    );
  }
  if (error) {
    return (
      <PageState
        variant="error"
        title="Reception dashboard unavailable"
        description="We couldn’t load the latest records. Try again."
        action={() => refetch()}
        fullHeight={false}
      />
    );
  }

  const nowMs = dataUpdatedAt || Date.parse(dashboardData?.meta?.generated_at);
  const viewAppointment = (id) => navigate(`/appointments/${id}`);
  const checkInQueue = dashboardData?.check_in_queue || [];
  const recentRegistrations = dashboardData?.recent_registrations || [];
  const todaysAppointments = dashboardData?.todays_appointments || [];

  return (
    <div className="@container/reception space-y-5 px-4 py-4 sm:px-6">
      {isFetching && <p role="status" className="sr-only">Updating reception dashboard…</p>}
      <ReceptionStats
        moduleGate={moduleGate}
        checkInCount={checkInQueue.length}
        recentRegistrationCount={recentRegistrations.length}
        stats={dashboardData?.stats || {}}
      />
      {moduleGate.appointmentsEnabled && (
        <>
          <CheckInQueueSection
            appointments={checkInQueue}
            nowMs={nowMs}
            checkInPatient={canManage ? checkInPatient : null}
            onViewAppointment={viewAppointment}
          />
          <TodaysAppointmentsSection
            appointments={todaysAppointments}
            onViewAll={() => navigate('/appointments')}
            onViewAppointment={viewAppointment}
          />
        </>
      )}
      {moduleGate.patientRegistrationEnabled && (
        <RecentRegistrationsSection
          patients={recentRegistrations}
          moduleGate={moduleGate}
          onScheduleAppointment={canManage ? patientId => navigate('/appointments/create', { state: { patientId } }) : null}
          onViewPatient={id => navigate(`/patients/${encodeURIComponent(id)}/profile`)}
        />
      )}
    </div>
  );
}

function ReceptionStats({ moduleGate, checkInCount, recentRegistrationCount, stats }) {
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
    <dl className="grid grid-cols-2 gap-3 border-b border-border pb-4 @min-[34rem]/reception:grid-cols-[repeat(auto-fit,minmax(8rem,1fr))]">
      {entries.map(([label, count]) => (
        <div key={label} className="flex min-w-0 flex-col justify-between gap-1 only:col-span-full">
          <dt className="text-sm font-medium text-muted-foreground">{label}</dt>
          <dd className="text-xl font-semibold tabular-nums">
            {count ?? '—'}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ReceptionSection({ title, description, empty, action, children }) {
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-heading text-lg font-semibold">{title}</h2>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      {children.length ? (
        <ul className="divide-y divide-border border-y border-border">{children}</ul>
      ) : (
        <p className="border-b border-border pb-3 text-sm text-muted-foreground">{empty}</p>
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

function CheckInQueueSection({ appointments, nowMs, checkInPatient, onViewAppointment }) {
  const identity = useId();
  return (
    <ReceptionSection
      title="Check-In Queue"
      description={isRustV2ApiMode() ? "Counts and queue cover up to 50 appointments today." : null}
      empty="No appointments awaiting check-in in this list."
    >
      {appointments.map((appointment, index) => (
        <li key={appointment.id} className="flex flex-wrap items-center gap-3 py-3">
          <div className="min-w-20">
            <p className="text-sm font-medium tabular-nums">{formatDate(appointment.start_time, 'h:mm a') || 'Time unavailable'}</p>
            {Date.parse(appointment.start_time) < nowMs && (
              <span className="text-xs font-medium text-[color:var(--chronicle-amber-foreground)]">Past start</span>
            )}
          </div>
          <PatientIdentity identityId={`${identity}-${index}`} name={appointment.patient_name} mrn={appointment.patient_mrn} record={appointment} />
          {(appointment.appointment_type_name || appointment.appointment_type || appointment.practitioner_name) && (
            <div className="min-w-0 flex-1 basis-28 text-sm text-muted-foreground [overflow-wrap:anywhere]">
              <p>{appointment.appointment_type_name || appointment.appointment_type}</p>
              <p>{appointment.practitioner_name}</p>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button aria-describedby={`${identity}-${index}`} size="sm" variant="outline" className="pointer-coarse:h-10" onClick={() => onViewAppointment(appointment.id)}>View Details</Button>
            {checkInPatient && (
              <Button
                aria-describedby={`${identity}-${index}`}
                disabled={checkInPatient.isPending || (isRustV2ApiMode() && !appointment.patient_id)}
                onClick={() => checkInPatient.mutate({
                  appointmentId: appointment.id,
                  patientId: appointment.patient_id,
                  clinicId: appointment.clinic_id,
                })}
              >
                {checkInPatient.isPending && checkInPatient.variables?.appointmentId === appointment.id
                  ? 'Checking in…'
                  : 'Check In'}
              </Button>
            )}
          </div>
        </li>
      ))}
    </ReceptionSection>
  );
}

function TodaysAppointmentsSection({ appointments, onViewAll, onViewAppointment }) {
  return (
    <ReceptionSection
      title="Today's Appointments"
      empty="No appointments scheduled for today."
      action={<Button variant="outline" size="sm" className="pointer-coarse:h-10" onClick={onViewAll}>View All</Button>}
    >
      {appointments.map((appointment) => (
        <li key={appointment.id}>
          <button
            type="button"
            className="flex w-full flex-wrap items-center gap-3 py-3 text-left text-sm hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onViewAppointment(appointment.id)}
          >
            <span className="min-w-20 font-medium tabular-nums">{formatDate(appointment.start_time, 'h:mm a') || 'Time unavailable'}</span>
            <span className="min-w-0 flex-1 basis-36 [overflow-wrap:anywhere]">
              <span className="block font-semibold">{appointment.patient_name}</span>
              <span className="block font-mono text-xs text-muted-foreground">{appointment.patient_mrn || 'MRN unavailable'}</span>
            </span>
            <span className="text-muted-foreground [overflow-wrap:anywhere]">{appointment.practitioner_name}</span>
            <span className="text-sm font-medium capitalize">
              {appointment.status?.replace(/[_-]/g, ' ') || 'Status unavailable'}
            </span>
          </button>
        </li>
      ))}
    </ReceptionSection>
  );
}

function RecentRegistrationsSection({ patients, moduleGate, onScheduleAppointment, onViewPatient }) {
  const identity = useId();
  return (
    <ReceptionSection
      title={isRustV2ApiMode() ? 'Active Patients' : 'Recent Registrations'}
      description={isRustV2ApiMode() ? 'Up to 10 active patient records.' : 'New patients registered in the last 24 hours'}
      empty="No patient records in this list."
    >
      {patients.map((patient, index) => (
        <li key={patient.id} className="flex flex-wrap items-center gap-3 py-3">
          <PatientIdentity identityId={`${identity}-${index}`} name={patient.full_name} mrn={patient.mrn} record={patient} />
          {formatDate(patient.created_at, 'MMM d, yyyy h:mm a') && (
            <p className="text-sm text-muted-foreground">Registered {formatDate(patient.created_at, 'MMM d, yyyy h:mm a')}</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button aria-describedby={`${identity}-${index}`} variant="outline" size="sm" className="pointer-coarse:h-10" onClick={() => onViewPatient(patient.id)}>View Profile</Button>
            {moduleGate.appointmentsEnabled && onScheduleAppointment && (
              <Button aria-describedby={`${identity}-${index}`} onClick={() => onScheduleAppointment(patient.id)}>Schedule Appointment</Button>
            )}
          </div>
        </li>
      ))}
    </ReceptionSection>
  );
}
