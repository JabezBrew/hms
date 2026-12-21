import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right.js';
import Bed from 'lucide-react/dist/esm/icons/bed.js';
import BookOpen from 'lucide-react/dist/esm/icons/book-open.js';
import ClipboardList from 'lucide-react/dist/esm/icons/clipboard-list.js';
import Siren from 'lucide-react/dist/esm/icons/siren.js';
import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js';
import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { MyWorkPreviewList } from '@/features/care-areas/components/CareAreaWorkTables';
import { useCareAreaMyWork, useSingleClinic } from '@/features/care-areas/hooks/useCareAreaQueries';
import { useDashboardModuleGates } from '@/features/dashboards/hooks';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuth } from '@/lib/auth';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { clinicalResumeOptions, retryPreviewRead, useClinicalPollInterval } from '@/shared/hooks/useClinicalPollInterval';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { userHasCapability } from '@/shared/lib/access';
import { canOpenCareArea, CARE_AREA_FEATURES } from '@/shared/lib/features';

const WORK_AREAS = [
  {
    key: 'outpatient',
    title: 'Outpatient',
    description: 'Clinic sessions today',
    href: '/care-areas/outpatient',
    icon: Stethoscope,
    features: CARE_AREA_FEATURES.outpatient,
  },
  {
    key: 'inpatient',
    title: 'Inpatient',
    description: 'Assigned wards and ward board',
    href: '/care-areas/inpatient',
    icon: Bed,
    features: CARE_AREA_FEATURES.inpatient,
  },
  {
    key: 'emergency',
    title: 'Emergency',
    description: 'Emergency assignments and triage',
    href: '/care-areas/emergency',
    icon: Siren,
    features: CARE_AREA_FEATURES.emergency,
  },
  {
    key: 'my-patients',
    title: 'My context',
    description: 'Patients related to your current clinical context',
    href: '/patients/my-patients',
    icon: ClipboardList,
    features: ['patient_chronicle'],
  },
  {
    key: 'directory',
    title: 'Patient Directory',
    description: 'Search all patient records',
    href: '/patients',
    icon: BookOpen,
    features: ['patient_registration'],
  },
];

function canOpenArea(user, key) {
  if (CARE_AREA_FEATURES[key]) return canOpenCareArea(user, key);
  if (!isRustV2ApiMode()) return true;
  return userHasCapability(user, 'patient.demographics.view')
    && user?.accessContext?.features?.includes('patients')
    && user?.accessContext?.patient_visibility?.includes('demographics');
}

function areaShortcut(key, clinicId, assignments) {
  if (key === 'outpatient' && clinicId) {
    return { href: `/clinics/${clinicId}/waiting-room`, label: 'Waiting room' };
  }
  if (key === 'inpatient' && assignments?.length === 1) {
    const wardId = assignments[0]?.ward_id;
    if (typeof wardId === 'string' && /^[\w-]+$/.test(wardId)) {
      return { href: `/wards/${wardId}/board`, label: 'Ward Board' };
    }
  }
  return null;
}

export default function MyWorkPage({ title = 'My Work', path = '/my-work', Actions }) {
  const { user } = useAuth();
  const moduleGate = useDashboardModuleGates();
  const visibleAreas = moduleGate.hasFeatureMap && !moduleGate.isError && !moduleGate.admissionDenied
    ? WORK_AREAS.filter((area) => moduleGate.canUse(area.features) && canOpenArea(user, area.key))
    : [];
  const hasPreview = visibleAreas.some((area) => area.key !== 'directory');
  const refetchInterval = useClinicalPollInterval();
  const myWorkQuery = useCareAreaMyWork({
    enabled: hasPreview,
    // Empty previews can gain a triage assignment without a dashboard event.
    ...(isRustV2ApiMode() && hasPreview && {
      ...clinicalResumeOptions,
      retry: retryPreviewRead,
      refetchInterval,
    }),
  });
  const clinicId = useSingleClinic(visibleAreas.some((area) => area.key === 'outpatient'));
  const myWork = myWorkQuery.error || myWorkQuery.isPlaceholderData ? null : myWorkQuery.data;
  const pageMeta = usePageMeta({
    title: `${title} | Hospital Management System`,
    breadcrumbs: [{ label: title, path }],
  });

  return (
    <PageShell>
      {pageMeta}
      <PageHeader
        title={title}
        actions={Actions && moduleGate.hasFeatureMap && !moduleGate.isError && !moduleGate.admissionDenied
          ? <Actions moduleGate={moduleGate} user={user} />
          : null}
        size="md"
      />
      <div className="@container/work space-y-6 p-4 sm:p-5">
        {moduleGate.isResolving ? (
          <PageState variant="loading" fullHeight={false} className="rounded-lg border border-border" />
        ) : null}

        {!moduleGate.isResolving && (!moduleGate.hasFeatureMap || moduleGate.isError) ? (
          <PageState
            variant="error"
            title="Work areas unavailable"
            description="Your work areas could not be loaded."
            action={() => moduleGate.refetch()}
            fullHeight={false}
            className="rounded-lg border border-border"
          />
        ) : null}

        {!moduleGate.isResolving && moduleGate.hasFeatureMap && !moduleGate.isError && visibleAreas.length === 0 ? (
          <PageState
            variant="empty"
            title="No work areas enabled"
            description="You have no assigned work areas at this facility."
            fullHeight={false}
            className="rounded-lg border border-border"
          />
        ) : null}

        {!moduleGate.isResolving && moduleGate.hasFeatureMap && visibleAreas.length > 0 ? (
          <section className="grid grid-cols-1 items-start gap-3 @min-[32rem]/work:grid-cols-2 @min-[49rem]/work:grid-cols-3" aria-label="Care contexts">
            {visibleAreas.map((area) => (
              <WorkAreaCard
                key={area.key}
                area={area}
                shortcut={areaShortcut(area.key, clinicId, myWorkQuery.isFetching ? null : myWork?.inpatient?.assigned_wards)}
                myWork={myWork}
                isLoading={myWorkQuery.isLoading}
                error={myWorkQuery.error}
              />
            ))}
          </section>
        ) : null}
      </div>
    </PageShell>
  );
}

function WorkAreaCard({ area, shortcut, myWork, isLoading, error }) {
  const Icon = area.icon;
  const preview = getAreaPreview(area.key, myWork);

  return (
    <Card className="min-w-0 gap-3 py-3">
      <CardHeader className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <div className="shrink-0 text-primary">
            <Icon className="size-5" aria-hidden="true" />
          </div>
          <CardTitle className="font-heading text-[15px] leading-snug font-semibold">{area.title}</CardTitle>
        </div>
        <CardAction className="ml-auto self-center">
          <Button asChild size="sm" variant="outline">
            <Link to={shortcut?.href ?? area.href} aria-label={`Open ${shortcut?.label ?? area.title}`}>
              {shortcut?.label ?? <span className="hidden @min-[15rem]/card-header:inline">Open</span>}
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </Button>
        </CardAction>
        <CardDescription className="basis-full">
          {shortcut
            ? <Link className="text-primary underline-offset-4 hover:underline" to={area.href}>All {area.title.toLowerCase()} actions</Link>
            : area.description}
        </CardDescription>
      </CardHeader>
      {area.key !== 'directory' && <CardContent className="border-t border-border p-0">
        {isLoading ? (
          <p className="px-4 py-4 text-sm text-muted-foreground">Loading current work</p>
        ) : error ? (
          <p className="px-4 py-4 text-sm text-muted-foreground">Current work unavailable</p>
        ) : preview ? (
          <>
            <MyWorkPreviewList items={preview.items} type={preview.type} />
            {preview.hasMore ? (
              <Link to={area.href} className="block border-t border-border px-4 py-2 text-sm text-primary hover:underline">
                More in {area.title}
              </Link>
            ) : null}
          </>
        ) : null}
      </CardContent>}
    </Card>
  );
}

function getAreaPreview(key, myWork) {
  if (!myWork) return null;

  if (key === 'outpatient') {
    const items = [
      ...(myWork.outpatient?.active_visits || []),
      ...(myWork.outpatient?.appointments || []),
    ];
    return {
      items: items.slice(0, 5),
      hasMore: items.length > 5 || Boolean(myWork.outpatient?.has_more_active_visits || myWork.outpatient?.has_more_appointments),
      type: 'patient',
    };
  }

  if (key === 'inpatient') {
    return {
      items: myWork.inpatient?.assigned_wards || [],
      hasMore: false,
      type: 'ward',
    };
  }

  if (key === 'emergency') {
    const items = [
      ...(myWork.emergency?.assigned_triage || []),
      ...(myWork.emergency?.waiting_triage || []),
    ];
    return {
      items: items.slice(0, 5),
      hasMore: items.length > 5 || Boolean(myWork.emergency?.has_more_assigned_triage || myWork.emergency?.has_more_waiting_triage),
      type: 'patient',
    };
  }

  if (key === 'my-patients') {
    return {
      items: myWork.patient_context?.recent_patients || [],
      hasMore: Boolean(myWork.patient_context?.has_more_recent_patients),
      type: 'context',
    };
  }

  return null;
}
