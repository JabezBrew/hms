import Plus from 'lucide-react/dist/esm/icons/plus.js';
import { Link } from 'react-router-dom';

import FacilityRequiredPanel from '@/components/facilities/FacilityRequiredPanel';
import { Button } from '@/components/ui/button';
import { canManageAppointments, canReadAppointments } from '@/features/appointments/access';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuth } from '@/lib/auth';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import MyWorkPage from './MyWorkPage';

function ProviderActions({ moduleGate, user }) {
  if (!moduleGate.appointmentsEnabled || (isRustV2ApiMode() && !canReadAppointments(user))) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button asChild variant="outline" size="sm">
        <Link to="/appointments">Schedule</Link>
      </Button>
      {(!isRustV2ApiMode() || canManageAppointments(user)) && (
        <Button asChild size="sm">
          <Link to="/appointments/create"><Plus aria-hidden="true" />New Appointment</Link>
        </Button>
      )}
    </div>
  );
}

export default function ProviderDashboard() {
  const { facilityCode } = useAuth();
  if (!facilityCode) {
    return (
      <PageShell>
        <PageHeader title="Provider Dashboard" />
        <div className="p-4"><FacilityRequiredPanel /></div>
      </PageShell>
    );
  }

  return <MyWorkPage title="Provider Dashboard" path="/dashboard/provider" Actions={ProviderActions} />;
}
