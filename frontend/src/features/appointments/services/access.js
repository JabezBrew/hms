import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { ROLE_GROUPS } from '@/shared/constants/roles';

export { canReadAppointments as canReadServices, canManageAppointments as canManageServices } from '../access';
export const bookableServiceRouteAccess = () => isRustV2ApiMode() ? { roles: [], capabilities: ['appointment.view'], features: ['appointments'] } : { roles: ROLE_GROUPS.APPOINTMENTS };
