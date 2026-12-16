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
import { useCareAreaMyWork } from '@/features/care-areas/hooks/useCareAreaQueries';
import { useDashboardModuleGates } from '@/features/dashboards/hooks';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { clinicalResumeOptions, retryPreviewRead, useClinicalPollInterval } from '@/shared/hooks/useClinicalPollInterval';
import { usePageMeta } from '@/shared/hooks/usePageMeta';

const WORK_AREAS = [
  {
    key: 'outpatient',
    title: 'Outpatient',
    description: 'Clinic sessions today',
    href: '/care-areas/outpatient',
    icon: Stethoscope,
    features: ['outpatient_encounters'],
  },
  {
    key: 'inpatient',
    title: 'Inpatient',
    description: 'Assigned wards and ward board',
    href: '/care-areas/inpatient',
    icon: Bed,
    features: ['ward_task_board', 'patient_chronicle', 'wards', 'inpatient_admissions', 'nursing_workflows'],
  },
  {
    key: 'emergency',
    title: 'Emergency',
    description: 'Emergency assignments and triage',
    href: '/care-areas/emergency',
    icon: Siren,
    features: ['emergency_encounters'],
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

export default function MyWorkPage() {
  const moduleGate = useDashboardModuleGates();
  const visibleAreas = WORK_AREAS.filter((area) => moduleGate.canUse(area.features));
  const hasPreview = visibleAreas.some((area) => area.key !== 'directory');
  const refetchInterval = useClinicalPollInterval();
  const myWorkQuery = useCareAreaMyWork({
    enabled: moduleGate.hasFeatureMap,
    ...(isRustV2ApiMode() && { retry: retryPreviewRead }),
    // Empty previews can gain a triage assignment without a dashboard event.
    ...(isRustV2ApiMode() && hasPreview && !moduleGate.isError && !moduleGate.admissionDenied && {
      ...clinicalResumeOptions,
      refetchInterval,
    }),
  });
  const pageMeta = usePageMeta({
    title: 'My Work | Hospital Management System',
    breadcrumbs: [{ label: 'My Work', path: '/my-work' }],
  });

  return (
    <PageShell>
      {pageMeta}
      <PageHeader
        title="My Work"
        description="Start from the care context you are working in"
        size="md"
      />
      <div className="p-5 sm:p-7 space-y-6">
        {moduleGate.isResolving ? (
          <PageState variant="loading" fullHeight={false} className="rounded-lg border border-border" />
        ) : null}

        {!moduleGate.isResolving && !moduleGate.hasFeatureMap ? (
          <PageState
            variant="error"
            title="Work areas unavailable"
            description={moduleGate.error?.message || 'Module entitlements could not be loaded.'}
            action={() => moduleGate.refetch()}
            fullHeight={false}
            className="rounded-lg border border-border"
          />
        ) : null}

        {!moduleGate.isResolving && moduleGate.hasFeatureMap && visibleAreas.length === 0 ? (
          <PageState
            variant="empty"
            title="No work areas enabled"
            description="No clinical work areas are enabled for this deployment."
            fullHeight={false}
            className="rounded-lg border border-border"
          />
        ) : null}

        {!moduleGate.isResolving && moduleGate.hasFeatureMap && visibleAreas.length > 0 ? (
          <section className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3" aria-label="Care contexts">
            {visibleAreas.map((area) => (
              <WorkAreaCard
                key={area.key}
                area={area}
                myWork={myWorkQuery.data}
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

function WorkAreaCard({ area, myWork, isLoading, error }) {
  const Icon = area.icon;
  const preview = getAreaPreview(area.key, myWork);

  return (
    <Card className="rounded-[14px] transition-colors hover:border-input">
      <CardHeader className="gap-3 has-data-[slot=card-action]:grid-cols-[minmax(0,1fr)_auto]">
        <div className="flex min-w-0 items-center gap-3">
          <div className="shrink-0 rounded-[10px] border border-border/70 bg-secondary p-2 text-primary">
            <Icon className="size-4" aria-hidden="true" />
          </div>
          <CardTitle className="truncate font-heading text-[15px] font-semibold">{area.title}</CardTitle>
        </div>
        <CardAction className="row-span-1">
          <Button asChild size="sm" variant="outline">
            <Link to={area.href} aria-label={`Open ${area.title}`}>
              Open
              <ArrowRight className="ml-1.5 size-4" aria-hidden="true" />
            </Link>
          </Button>
        </CardAction>
        <CardDescription className="col-span-full">{area.description}</CardDescription>
      </CardHeader>
      <CardContent className="border-t border-border p-0">
        {isLoading ? (
          <p className="px-4 py-4 text-sm text-muted-foreground">Loading current work</p>
        ) : error ? (
          <p className="px-4 py-4 text-sm text-muted-foreground">Current work unavailable</p>
        ) : preview ? (
          <>
            <MyWorkPreviewList items={preview.items} type={preview.type} />
            {preview.hasMore ? (
              <p className="border-t border-border px-4 py-2 font-mono text-[10px] text-muted-foreground">
                More in {area.title}
              </p>
            ) : null}
          </>
        ) : (
          <p className="px-4 py-4 text-sm text-muted-foreground">Open this area to continue</p>
        )}
      </CardContent>
    </Card>
  );
}

function getAreaPreview(key, myWork) {
  if (!myWork) return null;

  if (key === 'outpatient') {
    return {
      items: [
        ...(myWork.outpatient?.active_visits || []),
        ...(myWork.outpatient?.appointments || []),
      ].slice(0, 5),
      hasMore: Boolean(myWork.outpatient?.has_more_active_visits || myWork.outpatient?.has_more_appointments),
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
    return {
      items: [
        ...(myWork.emergency?.assigned_triage || []),
        ...(myWork.emergency?.waiting_triage || []),
      ].slice(0, 5),
      hasMore: Boolean(myWork.emergency?.has_more_assigned_triage || myWork.emergency?.has_more_waiting_triage),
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
