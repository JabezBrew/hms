import { lazy, Suspense } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PharmacyQueue } from '@/components/pharmacy';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';

const TakeHomeDischargeSupply = lazy(() => import('@/features/discharge/components/TakeHomeDischargeSupply').then(({ TakeHomeDischargeSupply }) => ({ default: TakeHomeDischargeSupply })));

/**
 * PharmacyDispensingPage - Chronicle-styled pharmacy dispensing workflow
 *
 * Features:
 * - Review pending medication orders
 * - Dispense medications individually or in bulk
 * - Track overdue medications
 */
export default function PharmacyDispensingPage() {
  const [params] = useSearchParams();
  const discharge = params.get('discharge');
  return (
    <PageShell>
      <PageHeader
        title="Pharmacy Dispensing"
        description="Review and dispense medications for patient administration"
        contentClassName="max-w-7xl mx-auto w-full"
      />

      {/* Main Content */}
      <div className="px-4 sm:px-6 py-4">
        <div className="mx-auto max-w-7xl space-y-4">
          {isRustV2ApiMode() && <Suspense fallback={null}>
            <TakeHomeDischargeSupply pharmacy discharge={discharge} />
          </Suspense>}
          {(!discharge || !isRustV2ApiMode()) && <PharmacyQueue />}
        </div>
      </div>
    </PageShell>
  );
}
