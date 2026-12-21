import { useLocation, useParams, useNavigate } from 'react-router-dom';
import { usePractitioner, useStaffMember } from '@/features/staff/hooks';
import StaffDetail from '@/components/staff/StaffDetail';
import { PageState } from '@/shared/components/page/PageState';
import { Button } from '@/components/ui/button';
import { PageShell } from '@/shared/components/page/PageShell';
import { navigateToReturnTo } from '@/shared/lib/returnTo';

const StaffDetailPage = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();

  // Use React Query hooks for data fetching
  const {
    data: staff,
    isLoading: isStaffLoading,
    isError: isStaffError,
    refetch,
  } = useStaffMember(id);

  const staffUserType = staff?.user_details?.user_type || staff?.user_type || '';
  const shouldLoadPractitioner = !isStaffError && ['doctor', 'nurse', 'lab_technician', 'pharmacist'].includes(staffUserType);

  const {
    data: practitioner,
    isLoading: isPractitionerLoading,
  } = usePractitioner(id, {
    enabled: Boolean(id && shouldLoadPractitioner),
    retry: false,
  });

  // Determine overall loading state
  const loading = isStaffLoading || (shouldLoadPractitioner && isPractitionerLoading);

  const handleBack = () => {
    navigateToReturnTo(navigate, location, '/staff');
  };

  if (loading) {
    return (
      <PageShell>
        <PageState variant="loading" title="Loading staff details" className="mx-auto w-full max-w-4xl" />
      </PageShell>
    );
  }

  if (isStaffError || !staff) {
    return (
      <PageShell>
        <PageState
          variant="error"
          title="Staff details unavailable"
          action={(
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="outline" onClick={handleBack}>Back to Staff Directory</Button>
              <Button onClick={() => refetch()}>Retry</Button>
            </div>
          )}
        />
      </PageShell>
    );
  }

  return (
    <StaffDetail
      staff={staff}
      practitioner={practitioner}
      onBack={handleBack}
      onDeleted={handleBack}
    />
  );
};

export default StaffDetailPage;
