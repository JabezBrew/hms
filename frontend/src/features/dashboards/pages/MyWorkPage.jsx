import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';

import FacilityRequiredPanel from '@/components/facilities/FacilityRequiredPanel';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { rosterPaths } from '@/features/admin/roster/access';
import { CareAreaSection, MyWorkPreviewList } from '@/features/care-areas/components/CareAreaWorkTables';
import { useCareAreaMyWork } from '@/features/care-areas/hooks/useCareAreaQueries';
import { useDashboardModuleGates, useDoctorDashboard } from '@/features/dashboards/hooks';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuth } from '@/lib/auth';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { clinicalResumeOptions, retryPreviewRead, useClinicalPollInterval } from '@/shared/hooks/useClinicalPollInterval';
import { useFallbackPollInterval } from '@/shared/hooks/useNetworkProfile';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { useUrlEnumParam } from '@/shared/hooks/useUrlEnumParam';
import { ADMIN_CAPABILITIES } from '@/shared/constants/roles';
import { userHasAnyCapability } from '@/shared/lib/access';
import { canUseEmergencyEncounters, CARE_AREA_FEATURES } from '@/shared/lib/features';
import { optionalReadAccess } from '@/shared/lib/optionalReadAccess';
import { canAccessPath } from '@/shared/lib/workspaceAccess';

const OutpatientQueue = lazy(() => import('@/features/care-areas/components/OutpatientQueue'));
const InpatientWork = lazy(() => import('@/features/care-areas/components/InpatientWork'));
const TriageQueuePanel = lazy(() => import('@/features/triage/pages/TriagePage').then(module => ({ default: module.TriageQueuePanel })));
const labels = { outpatient: 'Outpatient', inpatient: 'Inpatient', emergency: 'Emergency' };

export default function MyWorkPage() {
  const [clinicPage, setClinicPage] = useState(null);
  const { user, facilityCode } = useAuth();
  const gate = useDashboardModuleGates();
  const ready = facilityCode && gate.hasFeatureMap && !gate.isError && !gate.admissionDenied;
  const areas = ready ? Object.keys(labels).filter(key =>
    gate.canUse(CARE_AREA_FEATURES[key]) && canAccessPath(user, '/care-areas/' + key)) : [];
  const [area, setArea] = useUrlEnumParam({
    param: 'tab', values: areas, defaultValue: areas[0], omitDefault: false,
  });
  const showContext = ready && gate.canUse(['patient_chronicle']) && canAccessPath(user, '/patients/my-patients');
  const enabled = Boolean(area || showContext);
  const refetchInterval = useClinicalPollInterval();
  const query = useCareAreaMyWork({
    enabled,
    ...(isRustV2ApiMode() && enabled && { ...clinicalResumeOptions, retry: retryPreviewRead, refetchInterval }),
  });
  const work = query.error || query.isPlaceholderData ? null : query.data;
  const meta = usePageMeta({ title: 'My Work | Hospital Management System', breadcrumbs: [{ label: 'My Work', path: '/my-work' }] });

  const personal = query.error
    ? <PageState variant="error" title="Current work unavailable" action={() => query.refetch()} fullHeight={false} />
    : query.isLoading ? <PageState variant="loading" fullHeight={false} />
      : <PersonalWork area={area} work={work} user={user} gate={gate} showContext={showContext} />;
  const lane = (
    <div className="grid min-w-0 items-start gap-4 @min-[66rem]/work:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="min-w-0 space-y-3">
        <Suspense fallback={<PageState variant="loading" title="Loading queue" fullHeight={false} />}>
          {area === 'outpatient' && <OutpatientQueue page={clinicPage} onPageChange={setClinicPage} />}
          {area === 'inpatient' && <InpatientWork assignments={work?.inpatient} loading={query.isLoading} />}
          {area === 'emergency' && <TriageQueuePanel />}
        </Suspense>
      </div>
      <aside className="min-w-0 space-y-3" aria-label="Personal work">{personal}</aside>
    </div>
  );

  return (
    <PageShell>
      {meta}
      <PageHeader title="My Work" size="md" actions={ready ? <WorkActions user={user} gate={gate} /> : null} />
      <div className="@container/work p-3 sm:p-4">
        {!facilityCode ? <FacilityRequiredPanel /> : gate.isResolving ? <PageState variant="loading" fullHeight={false} />
          : !ready ? <PageState variant="error" title="Work areas unavailable" action={() => gate.refetch()} fullHeight={false} />
            : !enabled ? <PageState variant="empty" title="No work areas enabled" fullHeight={false} />
              : !area ? personal : areas.length === 1 ? lane : (
                <Tabs value={area} onValueChange={setArea} activationMode="manual">
                  <TabsList aria-label="Care areas">
                    {areas.map(key => <TabsTrigger key={key} value={key}>{labels[key]}</TabsTrigger>)}
                  </TabsList>
                  <TabsContent value={area} key={area} className="min-w-0">{lane}</TabsContent>
                </Tabs>
              )}
      </div>
    </PageShell>
  );
}

function WorkActions({ user, gate }) {
  const roster = gate.rostersEnabled
    && userHasAnyCapability(user, [ADMIN_CAPABILITIES.ROSTER_VIEW, ADMIN_CAPABILITIES.ROSTER_MANAGE]);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {roster && canAccessPath(user, rosterPaths.duty) && (
        <Button size="sm" variant="outline" asChild><Link to={rosterPaths.duty}>Duty Roster</Link></Button>
      )}
      {gate.canUse(['patient_registration']) && canAccessPath(user, '/patients') && (
        <Button size="sm" variant="outline" asChild><Link to="/patients" aria-label="Open Patient Directory">Patients</Link></Button>
      )}
      {gate.appointmentsEnabled && canAccessPath(user, '/appointments') && (
        <Button size="sm" variant="outline" asChild><Link to="/appointments">Schedule</Link></Button>
      )}
      {gate.appointmentsEnabled && canAccessPath(user, '/appointments/create') && (
        <Button size="sm" asChild><Link to="/appointments/create">New appointment</Link></Button>
      )}
    </div>
  );
}

function PersonalWork({ area, work, user, gate, showContext }) {
  const [showWaiting, setShowWaiting] = useState(false);
  const outpatient = work?.outpatient;
  const emergency = work?.emergency;
  return (
    <>
      {area === 'outpatient' && (
        <>
          <CareAreaSection title="My active visits">
            <MyWorkPreviewList items={outpatient?.active_visits} />
            {isRustV2ApiMode() && optionalReadAccess(user).dashboardSnapshot && (
              <div className="border-t px-3 py-2">
                <Button size="sm" variant="ghost" aria-expanded={showWaiting} onClick={() => setShowWaiting(!showWaiting)}>
                  Facility waiting count
                </Button>
                {showWaiting && <ClinicSnapshot />}
              </div>
            )}
          </CareAreaSection>
          <CareAreaSection title="My appointments today">
            <MyWorkPreviewList items={outpatient?.appointments} />
          </CareAreaSection>
        </>
      )}
      {area === 'emergency' && (
        <CareAreaSection title="My triage assignments">
          <MyWorkPreviewList items={emergency?.assigned_triage} />
          {gate.outpatientEncountersEnabled && canUseEmergencyEncounters(user, 'encounter.view') && canAccessPath(user, '/encounters') && (
            <Button size="sm" variant="ghost" asChild><Link to="/encounters?tab=emergency">Emergency encounters</Link></Button>
          )}
        </CareAreaSection>
      )}
      {showContext && (
        <CareAreaSection title="Recent patients" action={<Link className="text-sm underline" to="/patients?tab=mine">My Patients</Link>}>
          <MyWorkPreviewList items={work?.patient_context?.recent_patients} type="context" />
        </CareAreaSection>
      )}
    </>
  );
}

// Facility totals are separate from a clinician's bounded visit list. Avoid a
// second dashboard read and polling timer until this detail is requested.
export function ClinicSnapshot() {
  const refetchInterval = useFallbackPollInterval(30_000);
  const { data, loading, error } = useDoctorDashboard({ refetchInterval });
  const waiting = data.metrics?.find(metric => metric?.key === 'waiting_visits')?.value;
  const timestamp = Date.parse(data.meta?.generated_at);
  if (loading) return <p role="status">Loading waiting count…</p>;
  if (error || data.meta?.stale || !Number.isFinite(timestamp) || !Number.isSafeInteger(waiting) || waiting < 0) {
    return <p>Waiting count unavailable</p>;
  }
  return <p className="text-sm"><strong>{waiting}</strong> waiting or called across the facility · {new Date(timestamp).toLocaleString()}</p>;
}
