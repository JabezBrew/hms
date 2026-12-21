import UserPlus from 'lucide-react/dist/esm/icons/user-plus.js';
import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { useDashboardModuleGates } from '@/features/dashboards/hooks';
import { useTriageQueue } from '@/hooks/useVisitQueries';
import { useAuth } from '@/lib/auth';
import { canStartIntake, canUseEmergencyEncounters } from '@/shared/lib/features';

import { CareAreaScaffold } from '../components/CareAreaScaffold';
import {
  CareAreaSection,
  EmergencyQueueTable,
} from '../components/CareAreaWorkTables';

export default function EmergencyCareAreaPage() {
  const moduleGate = useDashboardModuleGates();
  const { user } = useAuth();
  const canIntake = moduleGate.emergencyEncountersEnabled && canStartIntake(user, 'emergency');
  const {
    data: triageQueue,
    isLoading,
    isFetching,
    error,
    refetch,
  } = useTriageQueue({ status: 'waiting', page_size: 25 });
  const triageEntries = Array.isArray(triageQueue?.results) ? triageQueue.results : [];

  return (
    <CareAreaScaffold
      title="Emergency"
      breadcrumb={{ label: 'Emergency', path: '/care-areas/emergency' }}
      actions={(
        <>
          <Button asChild size="sm">
            <Link to="/triage">Open triage</Link>
          </Button>
          {canIntake && moduleGate.patientRegistrationEnabled && moduleGate.patientChronicleEnabled && (
            <Button asChild size="sm" variant="outline">
              <Link to="/patients/find-or-register?intent=emergency" aria-label="Add Walk-In, start emergency registration">
                <UserPlus aria-hidden="true" />Add Walk-In
              </Link>
            </Button>
          )}
          {moduleGate.emergencyEncountersEnabled && moduleGate.outpatientEncountersEnabled && canUseEmergencyEncounters(user, 'encounter.view') && (
            <Button asChild size="sm" variant="outline">
              <Link to="/encounters?tab=emergency" aria-label="Open list Emergency Encounters">Emergency Encounters</Link>
            </Button>
          )}
        </>
      )}
    >
      <CareAreaSection
        title="Emergency Queue"
        description={triageQueue?.next ? `Showing ${triageEntries.length} waiting for triage. Open triage for more.` : 'Waiting for triage, by arrival'}
        action={(
          <Button type="button" size="sm" variant="outline" disabled={isFetching} onClick={() => refetch()}>
            {isFetching && !isLoading ? 'Refreshing…' : 'Refresh'}
          </Button>
        )}
      >
        {isLoading ? (
          <p role="status" className="px-4 py-8 text-sm text-muted-foreground">Loading emergency queue…</p>
        ) : error ? (
          <div className="space-y-3 px-4 py-6">
            <p role="alert" className="text-sm text-muted-foreground">Emergency queue could not be loaded.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => refetch()}>
              Retry
            </Button>
          </div>
        ) : (
          <EmergencyQueueTable entries={triageEntries} emptyLabel="No patients waiting for triage" />
        )}
      </CareAreaSection>
    </CareAreaScaffold>
  );
}
