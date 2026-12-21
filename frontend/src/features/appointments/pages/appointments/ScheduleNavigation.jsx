import { useAuth } from '@/lib/auth';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useSystemCapabilities } from '@/hooks/useSystemQueries';
import { WorkspaceNav } from '@/shared/components/page/WorkspaceNav';
import { canOpenWorkspace } from '@/shared/lib/workspaceAccess';
import { canOpenCareArea } from '@/shared/lib/features';
import { userHasAnyCapability } from '@/shared/lib/access';
import { ADMIN_CAPABILITIES, ROLE_GROUPS, ROLES } from '@/shared/constants/roles';
import { hasRosterFeature, rosterPaths } from '@/features/admin/roster/access';
import { canReadAppointments } from '../../access';

export const WAITLIST_PATH = '/appointments?tab=waitlist';

function ScheduleLinks({ user, activeHref }) {
  const { data } = useSystemCapabilities();

  const items = [{ href: '/appointments', label: 'Schedule' }];
  // Rust waitlist reads are governed by the referral service, not booking alone.
  if (canOpenCareArea(user, 'referrals')) items.push({ href: WAITLIST_PATH, label: 'Waitlist' });
  const role = user.role || user.user_type;
  if ((role === ROLES.RECEPTIONIST || role === 'front_desk' || activeHref === '/appointments/services')
      && canOpenWorkspace(user, '/appointments/services', data?.features)) {
    items.push({ href: '/appointments/services', label: 'Services' });
  }
  if ((ROLE_GROUPS.PRACTITIONER_AVAILABILITY.includes(role) || activeHref === '/practitioner-availability')
      && canOpenWorkspace(user, '/practitioner-availability', data?.features)) {
    items.push({ href: '/practitioner-availability', label: 'Availability' });
  }
  if (hasRosterFeature(user) && userHasAnyCapability(user, [ADMIN_CAPABILITIES.ROSTER_VIEW, ADMIN_CAPABILITIES.ROSTER_MANAGE])) {
    items.push({ href: rosterPaths.duty, label: 'Duty Roster' });
  }
  return <WorkspaceNav label="Appointments" items={items} activeHref={activeHref} />;
}

export function ScheduleNavigation({ activeHref }) {
  const { user } = useAuth();
  if (!isRustV2ApiMode() || !canReadAppointments(user)) return null;
  if (activeHref === '/appointments/services' && user.role === ROLES.ADMIN) return null;
  return <ScheduleLinks user={user} activeHref={activeHref} />;
}
