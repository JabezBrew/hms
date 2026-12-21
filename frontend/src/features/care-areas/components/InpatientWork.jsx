import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth';
import { canStartIntake } from '@/shared/lib/features';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { PageState } from '@/shared/components/page/PageState';
import { useWards } from '@/features/wards/hooks/useWardQueries';
import { normalizeApiResults } from '@/lib/utils';
import { CareAreaSection, MyWorkPreviewList } from './CareAreaWorkTables';

export default function InpatientWork({ assignments, loading }) {
  const { user } = useAuth();
  const canAdmit = canStartIntake(user, 'inpatient') && canAccessPath(user, '/patients/find-or-register');
  const { data, isLoading, error, refetch } = useWards({ is_active: true }, { enabled: canAdmit });
  const wards = normalizeApiResults(data);
  return (
    <>
      <CareAreaSection title="Assigned wards" action={(
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild size="sm"><Link to="/ward-board">Ward Board</Link></Button>
          {assignments?.can_view_all_wards && (
            <Button asChild size="sm" variant="outline"><Link to="/ward-board?scope=all">All wards</Link></Button>
          )}
          {canAccessPath(user, '/admissions/requests') && (
            <Button asChild size="sm" variant="outline"><Link to="/admissions/requests">Admission requests</Link></Button>
          )}
        </div>
      )}>
        {loading ? <PageState variant="loading" title="Loading ward assignments" fullHeight={false} />
          : assignments && <MyWorkPreviewList items={assignments.assigned_wards} type="ward" />}
      </CareAreaSection>
      {!canAdmit ? null : isLoading ? (
        <PageState fullHeight={false} variant="loading"
          title="Loading wards"
          description="Ward access is being resolved."
        />
      ) : error ? (
        <PageState variant="error" action={() => refetch()} fullHeight={false}
          title="Unable to load wards"
          description="Wards could not be loaded."
        />
      ) : wards.length === 0 ? (
        <PageState variant="empty" fullHeight={false}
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
    </>
  );
}
