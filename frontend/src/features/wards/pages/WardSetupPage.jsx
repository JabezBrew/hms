import { useAuth } from '@/lib/auth';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { canManageWardBeds, canViewWards } from '@/shared/lib/features';
import { WardBedForm } from '../components/WardCapacityForm';

export default function WardSetupPage() {
  const { user } = useAuth();
  const meta = usePageMeta({ title: 'New ward', breadcrumbs: [
    ...(canViewWards(user) ? [{ label: 'Wards', path: '/wards' }] : []),
    { label: 'New ward', path: '/wards/new' },
  ] });
  return <PageShell>
    {meta}
    <PageHeader title="New ward" description="Create a ward, then add each bed using its code." />
    {canManageWardBeds(user) ? <div className="mx-auto max-w-5xl p-4 sm:p-6"><WardBedForm /></div> : <PageState variant="error" title="Ward setup unavailable"
      description="You need permission to manage wards and beds at this facility." />}
  </PageShell>;
}
