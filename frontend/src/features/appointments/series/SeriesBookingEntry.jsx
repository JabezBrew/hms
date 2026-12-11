import { useState, useSyncExternalStore } from 'react';
import { useAuth } from '@/lib/auth';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { userHasCapability } from '@/shared/lib/access';
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope';
import { Button } from '@/components/ui/button';
import { SeriesBookingDialog } from './SeriesBookingDialog';
import { SeriesScheduleListEntry } from './SeriesScheduleList';
function Entry({ context, serviceAvailable, scope }) {
  const [open, setOpen] = useState(false), [opened, setOpened] = useState(false);
  return <><Button type="button" variant="outline" disabled={!serviceAvailable && !opened} onClick={() => { setOpened(true); setOpen(true); }}>{!serviceAvailable && opened ? 'Review existing booking request' : 'Several appointments'}</Button><SeriesBookingDialog canBook={serviceAvailable} open={open} onClose={() => setOpen(false)} context={context} scope={scope} /></>;
}
export function SeriesBookingEntry({ context, disabled, serviceAvailable }) {
  const { user } = useAuth();
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  if (!isRustV2ApiMode() || disabled || !user?.id || !user.facilityCode || !user.accessContext?.facility_id || !user.accessContext?.active_profile || !userHasCapability(user, 'appointment.manage') || !context.patientId) return null;
  const scope = requestAuthorizationScope(user, transport);
  return <div className="flex flex-wrap justify-end gap-2">
    <SeriesScheduleListEntry key={JSON.stringify([scope, context.patientId])} context={context} scope={scope} />
    {context.clinicId && context.serviceId && <Entry key={JSON.stringify([scope, context.patientId, context.clinicId, context.serviceId, context.practitionerId])} context={context} scope={scope} serviceAvailable={serviceAvailable === true} />}
  </div>;
}
