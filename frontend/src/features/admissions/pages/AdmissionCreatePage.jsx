import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.js';
import { useLocation, useNavigate } from 'react-router-dom';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { AdmissionForm } from '@/features/admissions/components/AdmissionForm';
import { Button } from '@/components/ui/button';

import { useWard } from '@/features/wards/hooks/useWardQueries';

/**
 * AdmissionCreatePage - admission case start page
 *
 * Features:
 * - Editorial header with ward context
 * - Starts the admission case workflow
 * - Supports pre-selected ward context
 */
export default function AdmissionCreatePage() {
  const location = useLocation();
  const navigate = useNavigate();
  const wardId = location.state?.wardId;

  // Fetch ward details only if wardId is provided (for display purposes)
  const { data: ward } = useWard(wardId, { enabled: !!wardId });

  // Build breadcrumbs based on context
  const breadcrumbs = wardId && ward
    ? [
        { label: 'Wards', path: '/wards' },
        { label: ward.name, path: `/wards/${wardId}` },
        { label: 'Start Admission' }
      ]
    : [
        { label: 'Wards', path: '/wards' },
        { label: 'New Admission' }
      ];

  const pageMeta = usePageMeta({
    title: 'Start Admission | Hospital Management System',
    breadcrumbs,
  });

  const handleBack = () => {
    if (wardId) {
      navigate(`/wards/${wardId}`);
    } else {
      navigate('/wards');
    }
  };

  return (
    <PageShell>
      {pageMeta}
      <PageHeader
        title="Start Admission"
        description={ward ? `${ward.name} · ${ward.available_beds_count} beds available` : undefined}
        actions={(
          <Button variant="outline" size="sm" onClick={handleBack}>
            <ChevronLeft className="size-4" />
            {wardId ? 'Back to Ward' : 'All Wards'}
          </Button>
        )}
      />
      <div className="mx-auto max-w-4xl p-3 sm:p-5">
        <AdmissionForm wardId={wardId} wardData={ward} />
      </div>
    </PageShell>
  );
}
