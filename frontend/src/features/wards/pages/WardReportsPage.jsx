import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.js';
import { lazy, Suspense } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { useAuth } from '@/lib/auth';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { canViewWards } from '@/shared/lib/features';

// Lazy load chart-heavy reports component to reduce initial bundle size
const WardOccupancyReports = lazy(() =>
  import('@/components/reports/WardOccupancyReports').then(m => ({ default: m.WardOccupancyReports }))
);

// Loading skeleton for reports
const ReportsLoadingFallback = () => (
  <div className="space-y-6">
    <div className="flex gap-4">
      <Skeleton className="h-32 flex-1" />
      <Skeleton className="h-32 flex-1" />
      <Skeleton className="h-32 flex-1" />
    </div>
    <Skeleton className="h-64 w-full" />
    <Skeleton className="h-48 w-full" />
  </div>
);

/**
 * WardReportsPage - Chronicle-style ward reports page
 *
 * Features:
 * - Comprehensive ward analytics
 * - Export capabilities
 */
export default function WardReportsPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const canOpenDirectory = !isRustV2ApiMode() || canViewWards(user);
  const pageMeta = usePageMeta({
    title: 'Ward Reports | Hospital Management System',
    breadcrumbs: [
      ...(canOpenDirectory ? [{ label: 'Wards', path: '/wards' }] : []),
      { label: 'Reports', path: '/wards/reports' },
    ],
  });

  return (
    <PageShell>
      {pageMeta}

      {/* Page Header */}
      <div className="border-b border-border bg-card/50">
        <div className="max-w-7xl mx-auto px-4 py-4 sm:px-6">
          <PageHeader
            wrap={false}
            title="Ward Occupancy Reports"
            size="md"
            actions={canOpenDirectory && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => navigate('/wards')}
                className="font-mono text-xs"
              >
                <ChevronLeft className="size-4 mr-1" />
                Back to Wards
              </Button>
            )}
          />
        </div>
      </div>

      {/* Main Content */}
      <div className="max-w-7xl mx-auto px-4 py-4 sm:px-6">
        <Suspense fallback={<ReportsLoadingFallback />}>
          <WardOccupancyReports />
        </Suspense>
      </div>
    </PageShell>
  );
}
