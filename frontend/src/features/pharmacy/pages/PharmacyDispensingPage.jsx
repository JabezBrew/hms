import { lazy, Suspense } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PharmacyQueue } from '@/components/pharmacy';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/lib/auth';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';

const TakeHomeDischargeSupply = lazy(() => import('@/features/discharge/components/TakeHomeDischargeSupply').then(({ TakeHomeDischargeSupply }) => ({ default: TakeHomeDischargeSupply })));

const caseId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function DispensingTabs() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const features = user?.accessContext?.features;
  const discharge = params.get('discharge')?.toLowerCase();
  const targeted = discharge !== undefined;
  const supply = targeted || params.get('tab') === 'discharge';
  // A case link always opens that case. Never propagate its patient or case
  // identifiers when the pharmacist explicitly switches to a general queue.
  const showTab = (value) => setParams(value === 'discharge' ? { tab: 'discharge' } : {});

  if (!Array.isArray(features) || !features.includes('admissions') || !features.includes('patients')) {
    if (!supply) return <PharmacyQueue />;
    return (
      <PageState
        variant="error"
        title="Discharge supply unavailable"
        fullHeight={false}
        action={<Button onClick={() => showTab('queue')}>Open dispensing queue</Button>}
      />
    );
  }
  const invalidCase = targeted && (!caseId.test(discharge) || params.getAll('discharge').length !== 1);
  return (
    <Tabs value={supply ? 'discharge' : 'queue'} onValueChange={showTab}>
      <TabsList aria-label="Pharmacy dispensing">
        <TabsTrigger value="queue">Dispensing Queue</TabsTrigger>
        <TabsTrigger value="discharge">Discharge Supply</TabsTrigger>
      </TabsList>
      <TabsContent value="queue"><PharmacyQueue /></TabsContent>
      <TabsContent value="discharge" className="space-y-3">
        {targeted && <Button size="sm" variant="outline" onClick={() => showTab('discharge')}>Show all discharges</Button>}
        {invalidCase ? <PageState variant="error" title="Invalid discharge link" fullHeight={false} /> : (
          <Suspense fallback={<PageState variant="loading" title="Loading discharge supply" fullHeight={false} />}>
            <TakeHomeDischargeSupply pharmacy discharge={discharge} />
          </Suspense>
        )}
      </TabsContent>
    </Tabs>
  );
}

export default function PharmacyDispensingPage() {
  const title = 'Pharmacy Dispensing';
  const metadata = usePageMeta({
    title,
    breadcrumbs: [{ label: 'Pharmacy', path: '/pharmacy/dispensing' }, { label: 'Dispensing' }],
  });
  return (
    <PageShell>
      {metadata}
      <PageHeader title={title} contentClassName="max-w-7xl mx-auto w-full" />
      <div className="px-4 sm:px-6 py-4">
        <div className="mx-auto max-w-7xl space-y-4">
          {isRustV2ApiMode() ? <DispensingTabs /> : <PharmacyQueue />}
        </div>
      </div>
    </PageShell>
  );
}
