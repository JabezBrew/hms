import { lazy, Suspense } from 'react';
import { Navigate } from 'react-router-dom';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { PageState } from '@/shared/components/page/PageState';
import { ScheduleNavigation } from '../pages/appointments/ScheduleNavigation';

const Directory = lazy(() => import('./BookableServiceDirectoryPage'));
export default function BookableServiceRoute() {
  if (!isRustV2ApiMode()) return <Navigate to="/appointments?tab=services" replace />;
  return (
    <>
      <ScheduleNavigation activeHref="/appointments/services" />
      <Suspense fallback={<PageState variant="loading" title="Loading bookable services" />}>
        <Directory />
      </Suspense>
    </>
  );
}
