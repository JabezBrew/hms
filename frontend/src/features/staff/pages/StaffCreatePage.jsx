import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.js';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import StaffForm from '@/components/staff/StaffForm';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { usePageMeta } from '@/shared/hooks/usePageMeta';

const StaffCreatePage = () => {
  const navigate = useNavigate();

  // Function to get staff ID from the response
  const getStaffId = (staff) => {
    if (staff?.id) {
      return staff.id;
    } else if (staff?.staff_details?.id) {
      return staff.staff_details.id;
    }
    return null;
  };

  const handleSuccess = (newStaff) => {
    toast.success('Staff member created successfully');
    // Get the staff ID from the response
    const staffId = getStaffId(newStaff);
    if (staffId) {
      // Navigate to the staff detail page
      navigate(`/staff/${staffId}`);
    } else {
      // Fallback to staff list if ID is not available
      navigate('/staff');
    }
  };

  const pageMeta = usePageMeta({
    title: 'Add Staff Member | Hospital Management System',
    breadcrumbs: [
      { label: 'Staff', path: '/staff' },
      { label: 'Add Staff Member' },
    ],
  });

  return (
    <PageShell>
      {pageMeta}
      <PageHeader
        title="Add Staff Member"
        description="Enter the staff profile and employment details for review."
        contentClassName="mx-auto w-full max-w-4xl"
      >
        <Button variant="ghost" size="sm" onClick={() => navigate('/staff')} className="self-start -ml-2">
          <ChevronLeft className="size-4 mr-1" />
          Back to Staff Directory
        </Button>
      </PageHeader>
      <div className="mx-auto w-full max-w-4xl p-4 sm:p-5">
        <StaffForm onSuccess={handleSuccess} />
      </div>
    </PageShell>
  );
};

export default StaffCreatePage;
