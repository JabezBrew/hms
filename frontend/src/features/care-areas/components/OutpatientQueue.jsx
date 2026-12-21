import { useSearchParams } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { ClinicWaitingRoomPanel } from '@/features/clinics/pages/ClinicWaitingRoomPage';
import { useAuth } from '@/lib/auth';
import { PageState } from '@/shared/components/page/PageState';
import { useClinicOptions } from '../hooks/useCareAreaQueries';

export default function OutpatientQueue({ page, onPageChange }) {
  const { user } = useAuth();
  const scope = useAuthScope(user);
  const [params, setParams] = useSearchParams();
  const requested = params.get('clinic');
  // Tabs unmount their queues. Keep opaque cursors in the host, scoped to
  // this session and selection, without putting cursors in browser history.
  const cursors = page?.scope === scope && page?.clinic === requested ? page.cursors : [null];
  const clinics = useClinicOptions(cursors.at(-1));
  if (clinics.isLoading || clinics.isPlaceholderData) return <PageState variant="loading" title="Loading clinics" fullHeight={false} />;
  if (clinics.isError) return <PageState variant="error" title="Unable to load clinics" action={() => clinics.refetch()} fullHeight={false} />;
  if (!clinics.data) return <PageState variant="empty" title="Clinic access unavailable" fullHeight={false} />;

  const { options, next } = clinics.data;
  const current = requested ?? options[0]?.id;
  // Never fall through to another clinic when a bookmarked clinic is unavailable.
  const selected = options.find(option => option.id === current);
  const select = (clinic, stack = cursors) => {
    onPageChange({ scope, clinic, cursors: stack });
    setParams(previous => {
      const result = new URLSearchParams(previous);
      if (clinic) result.set('clinic', clinic);
      else result.delete('clinic');
      result.delete('visit');
      return result;
    }, { replace: true });
  };

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {options.length > 0 && (
          <Select value={selected?.id || ''} onValueChange={select}>
            <SelectTrigger aria-label="Clinic" className="h-10 w-64 max-w-full">
              <SelectValue placeholder="Select clinic" />
            </SelectTrigger>
            <SelectContent>
              {options.map(clinic => (
                <SelectItem key={clinic.id} value={clinic.id}>{clinic.name || clinic.code || 'Clinic'}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {cursors.length > 1 && (
          <Button size="sm" variant="outline" onClick={() => select(null, cursors.slice(0, -1))}>Previous clinics</Button>
        )}
        {next && (
          <Button size="sm" variant="outline" onClick={() => select(null, [...cursors, next])}>More clinics</Button>
        )}
      </div>
      {selected
        ? <ClinicWaitingRoomPanel key={selected.id} clinicId={selected.id} clinic={selected} />
        : <PageState variant="empty" title={current ? 'The requested clinic is unavailable. Select a clinic to continue.' : 'No active clinics on this page'} fullHeight={false} />}
    </div>
  );
}
