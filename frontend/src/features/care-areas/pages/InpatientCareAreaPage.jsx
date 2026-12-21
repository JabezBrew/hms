import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuth } from '@/lib/auth';
import { ROLE_GROUPS } from '@/shared/constants/roles';
import { canStartIntake } from '@/shared/lib/features';
import { useWardBoardContext } from '@/features/ward-board/hooks';
import { useWards } from '@/features/wards/hooks/useWardQueries';
import { normalizeApiResults } from '@/lib/utils';

import {
  CareAreaEmptyState,
  CareAreaScaffold,
} from '../components/CareAreaScaffold';
import {
  CareAreaSection,
  MyWorkPreviewList,
} from '../components/CareAreaWorkTables';

export default function InpatientCareAreaPage() {
  const { user } = useAuth();
  const canAdmit = canStartIntake(user, 'inpatient');
  const canOpenRequests = canAdmit && (!isRustV2ApiMode() || ROLE_GROUPS.ADMISSIONS.includes(user?.role));
  const {
    data: wardsData,
    isLoading,
    error,
    refetch,
  } = useWards({ is_active: true }, { enabled: canAdmit });
  const {
    data: boardContext,
    isLoading: isContextLoading,
    error: contextError,
    refetch: refetchContext,
  } = useWardBoardContext();
  const wards = normalizeApiResults(wardsData);
  const assignedWards = Array.isArray(boardContext?.assigned_wards) ? boardContext.assigned_wards : [];

  return (
    <CareAreaScaffold
      title="Inpatient"
      description="Ward census, admissions, and discharge work"
      breadcrumb={{ label: 'Inpatient', path: '/care-areas/inpatient' }}
      actions={(
        <>
          <Button asChild size="sm">
            <Link to="/ward-board">Ward Board</Link>
          </Button>
          {canOpenRequests && (
            <Button asChild size="sm" variant="outline">
              <Link to="/admissions/requests">Admission Requests</Link>
            </Button>
          )}
        </>
      )}
    >
      <CareAreaSection
        title="Assigned Wards"
        action={boardContext?.can_view_all_wards ? (
          <Button asChild size="sm" variant="outline" className="font-mono text-xs">
            <Link to="/ward-board?scope=all">All wards</Link>
          </Button>
        ) : null}
      >
        {isContextLoading ? (
          <p className="px-4 py-8 text-sm text-muted-foreground">Loading ward assignments</p>
        ) : contextError ? (
          <div className="space-y-3 px-4 py-6">
            <p className="text-sm text-muted-foreground">{contextError.message || 'Ward assignments could not be loaded.'}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => refetchContext()}>
              Retry
            </Button>
          </div>
        ) : (
          <MyWorkPreviewList items={assignedWards} type="ward" />
        )}
      </CareAreaSection>

      {!canAdmit ? null : isLoading ? (
        <CareAreaEmptyState
          title="Loading wards"
          description="Ward access is being resolved."
        />
      ) : error ? (
        <CareAreaEmptyState
          title="Unable to load wards"
          description={error.message || 'Wards could not be loaded.'}
        />
      ) : wards.length === 0 ? (
        <CareAreaEmptyState
          title="No active wards"
          description="Active inpatient wards will appear here."
        />
      ) : (
        <CareAreaSection title="Start an admission" description="Choose a ward to find or register a patient.">
          <ul className="divide-y divide-border">
            {wards.map((ward) => {
              const name = ward.name || 'Ward';
              const department = ward.department?.name || ward.unit_name;
              return (
                <li key={ward.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <div className="min-w-0 flex-1 basis-36">
                    <p className="text-sm font-medium [overflow-wrap:anywhere]">{name}</p>
                    <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {[ward.code, department || (ward.ward_type !== ward.code && ward.ward_type)].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  {Number.isFinite(ward.available_beds_count) && (
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {ward.available_beds_count} {ward.available_beds_count === 1 ? 'bed' : 'beds'} available
                    </span>
                  )}
                  <Button asChild size="sm" variant="outline">
                    <Link to={`/patients/find-or-register?intent=inpatient&ward_id=${ward.id}`} aria-label={`Find or register ${name}`}>
                      Find or register
                    </Link>
                  </Button>
                </li>
              );
            })}
          </ul>
        </CareAreaSection>
      )}

      {canAdmit && error ? (
        <Button type="button" variant="outline" size="sm" onClick={() => refetch()}>
          Retry
        </Button>
      ) : null}
    </CareAreaScaffold>
  );
}
