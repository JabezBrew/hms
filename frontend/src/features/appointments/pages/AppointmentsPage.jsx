import Calendar from 'lucide-react/dist/esm/icons/calendar.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import CircleOff from 'lucide-react/dist/esm/icons/circle-off.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import Settings from 'lucide-react/dist/esm/icons/settings.js';
import UsersRound from 'lucide-react/dist/esm/icons/users-round.js';
import { useMemo, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuth } from '@/lib/auth';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { canOpenCareArea } from '@/shared/lib/features';
import { canManageAppointments } from '../access';
import { ScheduleNavigation, WAITLIST_PATH } from './appointments/ScheduleNavigation';

import AppointmentList from '@/features/appointments/components/AppointmentList';
import BookableServicesPanel from '@/features/appointments/components/BookableServicesPanel';
import SchedulingTemplatesPanel from '@/features/appointments/components/SchedulingTemplatesPanel';
import {
  useCreateSchedulingException,
  useCreateSchedulingSession,
  useSchedulingExceptions,
  useSchedulingServices,
  useSchedulingSessions,
} from '@/features/appointments/hooks';
import { clinicsApi } from '@/features/clinics/api';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { useUrlEnumParam } from '@/shared/hooks/useUrlEnumParam';
import { keyWith } from '@/shared/lib/queryKeys';
import { AppointmentMetrics } from './appointments/AppointmentMetrics';
import { AppointmentWaitlist } from './appointments/AppointmentWaitlist';
import {
  ExceptionForm,
  ExceptionRows,
  SessionForm,
  SessionRows,
} from './appointments/AppointmentScheduleSections';
import {
  initialExceptionForm,
  initialSessionForm,
  sessionOverview,
  todayIso,
  toUtcIso,
} from './appointments/appointmentsPageUtils';

const APPOINTMENT_TAB_VALUES = [
  'today',
  'appointments',
  'sessions',
  'templates',
  'waitlist',
  'exceptions',
  'services',
];
const APPOINTMENT_TAB_VALUE_SET = new Set(APPOINTMENT_TAB_VALUES);

function appointmentTabFromSearchParams(searchParams) {
  const tab = searchParams.get('tab');
  if (APPOINTMENT_TAB_VALUE_SET.has(tab)) {
    return tab;
  }
  if (searchParams.get('waitlist')) return 'waitlist';
  if (searchParams.get('clinic')) {
    return 'sessions';
  }
  return null;
}

function Waitlist({ targetEntryId }) {
  const { user } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  const navigate = useNavigate();
  const meta = usePageMeta({ title: 'Waitlist | Hospital Management System', breadcrumbs: [
    { label: 'Schedule', path: '/appointments' }, { label: 'Waitlist' },
  ] });
  if (!canOpenCareArea(user, 'referrals')) return <Navigate to="/unauthorized" replace />;
  const promote = (entry) => navigate('/appointments/create', {
    state: { patientId: entry.patient_id, waitlistId: entry.id },
  });
  return (
    <PageShell>
      {meta}
      <ScheduleNavigation activeHref={WAITLIST_PATH} />
      <PageHeader title="Waitlist" />
      <div className="min-w-0 p-3 sm:p-4 lg:p-5">
        <AppointmentWaitlist
          targetEntryId={targetEntryId}
          onPromote={network?.isReadOnly === false && canManageAppointments(user) ? promote : undefined}
        />
      </div>
    </PageShell>
  );
}

function ScopedSchedule({ clinic }) {
  const { user } = useAuth();
  const scope = useAuthScope(user);
  // Reset both form drafts before rendering a different clinic or authority.
  return <AppointmentsPage key={scope + ':' + clinic} targetClinicId={clinic} user={user} />;
}

const AppointmentsPage = ({ targetClinicId, user }) => {
  const rust = isRustV2ApiMode();
  const network = useReadOnlyMode({ optional: true });
  const canManage = !rust || (canManageAppointments(user) && network?.isReadOnly === false);
  const navigate = useNavigate();
  const { search: routeSearch } = useLocation();
  const routeSearchParams = useMemo(() => new URLSearchParams(routeSearch), [routeSearch]);
  const routeTab = appointmentTabFromSearchParams(routeSearchParams);
  const [view, setView] = useUrlEnumParam({
    param: 'tab',
    values: APPOINTMENT_TAB_VALUES,
    defaultValue: routeTab || (rust ? 'appointments' : 'today'),
    omitDefault: false,
  });
  const [sessionForm, setSessionForm] = useState(() => ({
    ...initialSessionForm(),
    ...(targetClinicId ? { clinic_id: targetClinicId } : {}),
  }));
  const [exceptionForm, setExceptionForm] = useState(initialExceptionForm);
  const createSession = useCreateSchedulingSession();
  const createException = useCreateSchedulingException();

  const pageMeta = usePageMeta({
    title: 'Schedule | Hospital Management System',
    breadcrumbs: [{ label: 'Schedule', path: '/appointments' }],
  });

  const today = useMemo(() => todayIso(), []);
  const todayDate = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

  const showCapacity = view !== 'appointments' && (view !== 'templates' || canManage);
  const needsServices = canManage && ['sessions', 'templates', 'services'].includes(view);
  const { data: services = [], isLoading: servicesLoading } = useSchedulingServices({ limit: 50 }, { enabled: needsServices });
  const { data: sessions = [], isLoading: sessionsLoading, isError: sessionsFailed, refetch: reloadSessions } = useSchedulingSessions({
    date: today,
    limit: 50,
    ...(targetClinicId ? { clinic_id: targetClinicId } : {}),
  }, { enabled: showCapacity });
  const { data: exceptions = [], isLoading: exceptionsLoading, isError: exceptionsFailed, refetch: reloadExceptions } = useSchedulingExceptions({
    start_date: today,
    end_date: today,
    limit: 50,
  }, { enabled: showCapacity });
  const { data: clinics = [] } = useQuery({
    queryKey: keyWith('clinics', 'scheduling-options'),
    enabled: showCapacity,
    queryFn: ({ signal }) => clinicsApi.list({ is_active: true, page_size: 100 }, { signal }),
    staleTime: 60 * 1000,
  });

  const { remainingCapacity, rows, overlaps } = useMemo(
    () => sessionOverview(sessions, exceptions),
    [sessions, exceptions],
  );
  const sessionsById = useMemo(
    () => new Map(sessions.map((session) => [session.id, session])),
    [sessions],
  );

  const handleSessionField = (field, value) => {
    setSessionForm((current) => ({ ...current, [field]: value }));
  };

  const handleExceptionField = (field, value) => {
    setExceptionForm((current) => ({ ...current, [field]: value }));
  };

  const handleCreateSession = async (event) => {
    event.preventDefault();
    if (!canManage) return;
    if (!sessionForm.name.trim()) {
      toast.error('Session name is required');
      return;
    }
    if (!sessionForm.clinic_id) {
      toast.error('Clinic is required');
      return;
    }

    try {
      await createSession.mutateAsync({
        ...sessionForm,
        starts_at: toUtcIso(sessionForm.date, sessionForm.start_time),
        ends_at: toUtcIso(sessionForm.date, sessionForm.end_time),
      });
      toast.success('Session created');
      setSessionForm(initialSessionForm());
      setView('today');
    } catch (error) {
      toast.error('Session was not created', {
        description: error.message || 'Please check the session details.',
      });
    }
  };

  const handleCreateException = async (event) => {
    event.preventDefault();
    if (!canManage) return;
    if (!exceptionForm.session_id) {
      toast.error('Session is required');
      return;
    }
    const session = sessionsById.get(exceptionForm.session_id);
    if (sessionsLoading || sessionsFailed || !session || (targetClinicId && session.clinic_id !== targetClinicId)) {
      toast.error('Choose a session from the current schedule');
      return;
    }
    if (!exceptionForm.reason.trim()) {
      toast.error('Exception reason is required');
      return;
    }

    try {
      await createException.mutateAsync({
        session_id: exceptionForm.session_id,
        starts_at: toUtcIso(exceptionForm.date, exceptionForm.start_time),
        ends_at: toUtcIso(exceptionForm.date, exceptionForm.end_time),
        reason: exceptionForm.reason,
      });
      toast.success('Exception created');
      setExceptionForm(initialExceptionForm());
    } catch (error) {
      toast.error('Exception was not created', {
        description: error.message || 'Please check the blocked time.',
      });
    }
  };

  const todayRows = sessionsFailed ? (
    <PageState variant="error" fullHeight={false} title="Could not load today's capacity" action={() => reloadSessions()} />
  ) : sessionsLoading ? (
    <PageState variant="loading" fullHeight={false} className="min-h-0 rounded-md border border-border" />
  ) : (
    <SessionRows sessions={rows} clinics={clinics} overlaps={overlaps} emptyTitle="No sessions today" targetClinicId={targetClinicId} />
  );

  if (!canManage && view === 'templates') return <Navigate to="/unauthorized" replace />;

  return (
    <PageShell>
      {pageMeta}
      <ScheduleNavigation activeHref="/appointments" />
      <PageHeader
        title="Schedule"
        meta={todayDate}
        size="lg"
        actions={canManage && (
          <Button onClick={() => navigate('/appointments/create')} className="gap-2">
            <Plus className="size-4" />
            Book Patient
          </Button>
        )}
      />

      <div className="@container min-w-0 space-y-3 p-3 sm:p-4 lg:p-5">
        {showCapacity && <AppointmentMetrics
          remainingCapacity={sessionsLoading || sessionsFailed ? '—' : remainingCapacity}
          sessionCount={sessionsLoading || sessionsFailed ? '—' : sessions.length}
          sessionsIcon={Calendar}
          capacityIcon={UsersRound}
        />}

        <Tabs value={view} onValueChange={setView} className="w-full min-w-0 gap-4">
          <TabsList aria-label="Schedule views" className="h-auto w-full flex-wrap gap-1 rounded-md [&_svg]:hidden @3xl:[&_svg]:block">
            <TabsTrigger value="today" className="h-auto gap-1.5 rounded-sm px-2 py-1.5 text-sm">
              <Clock className="size-4" />
              Today
            </TabsTrigger>
            <TabsTrigger value="appointments" className="h-auto gap-1.5 rounded-sm px-2 py-1.5 text-sm">
              <Calendar className="size-4" />
              Appointments
            </TabsTrigger>
            <TabsTrigger value="sessions" className="h-auto gap-1.5 rounded-sm px-2 py-1.5 text-sm">
              <Plus className="size-4" />
              Sessions
            </TabsTrigger>
            {canManage && <TabsTrigger value="templates" className="h-auto gap-1.5 rounded-sm px-2 py-1.5 text-sm">
              <RefreshCw className="size-4" />
              Templates
            </TabsTrigger>}
            {!rust && <TabsTrigger value="waitlist">Waitlist</TabsTrigger>}
            <TabsTrigger value="exceptions" className="h-auto gap-1.5 rounded-sm px-2 py-1.5 text-sm">
              <CircleOff className="size-4" />
              Exceptions
            </TabsTrigger>
            {!rust && <TabsTrigger value="services" className="h-auto gap-1.5 rounded-sm px-2 py-1.5 text-sm">
              <Settings className="size-4" />
              Services
            </TabsTrigger>}
          </TabsList>

          <TabsContent value="today" className="animate-chronicle-enter min-w-0 space-y-4">
            {todayRows}
          </TabsContent>

          <TabsContent value="appointments" className="animate-chronicle-enter min-w-0">
            <AppointmentList />
          </TabsContent>

          <TabsContent value="sessions" className="animate-chronicle-enter min-w-0 space-y-4">
            {canManage && <SessionForm
              form={sessionForm}
              clinics={clinics}
              services={services}
              servicesLoading={servicesLoading}
              createSession={createSession}
              onField={handleSessionField}
              onSubmit={handleCreateSession}
            />}

            {todayRows}
          </TabsContent>

          <TabsContent value="templates" className="animate-chronicle-enter min-w-0 space-y-4">
            {canManage && <SchedulingTemplatesPanel
              clinics={clinics}
              services={services}
              servicesLoading={servicesLoading}
            />}
          </TabsContent>

          {!rust && (
            <TabsContent value="waitlist" className="min-w-0">
              <AppointmentWaitlist
                targetEntryId={routeSearchParams.get('waitlist')}
                onPromote={(entry) => navigate('/appointments/create', {
                  state: { patientId: entry.patient_id, waitlistId: entry.id },
                })}
              />
            </TabsContent>
          )}

          <TabsContent value="exceptions" className="animate-chronicle-enter min-w-0 space-y-4">
            {canManage && <ExceptionForm
              form={exceptionForm}
              sessions={sessions}
              createException={createException}
              onField={handleExceptionField}
              onSubmit={handleCreateException}
            />}

            {exceptionsFailed ? (
              <PageState variant="error" fullHeight={false} title="Could not load blocked times" action={() => reloadExceptions()} />
            ) : exceptionsLoading ? (
              <PageState variant="loading" fullHeight={false} className="min-h-0 rounded-md border border-border" />
            ) : (
              <ExceptionRows exceptions={exceptions} sessionsById={sessionsById} />
            )}
          </TabsContent>

          {!rust && <TabsContent value="services" className="animate-chronicle-enter min-w-0">
            <BookableServicesPanel services={services} isLoading={servicesLoading} />
          </TabsContent>}
        </Tabs>
      </div>
    </PageShell>
  );
};

export default function ScheduleRoute() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const tab = params.get('tab');
  if (isRustV2ApiMode() && tab === 'services') return <Navigate to="/appointments/services" replace />;
  if (isRustV2ApiMode() && tab === 'availability') return <Navigate to="/practitioner-availability" replace />;
  if (isRustV2ApiMode() && (tab === 'waitlist' || (!APPOINTMENT_TAB_VALUE_SET.has(tab) && params.has('waitlist')))) {
    return <Waitlist targetEntryId={params.get('waitlist')} />;
  }
  return <ScopedSchedule clinic={params.get('clinic') || ''} />;
}
