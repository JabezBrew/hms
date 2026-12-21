/**
 * PatientCareTeamCard - Displays care team information for a patient encounter.
 *
 * Shows:
 * - Current primary team
 * - Original admitting team (if different from primary - indicates transfer)
 * - Active consulting teams
 */
import Users from 'lucide-react/dist/esm/icons/users.js';
import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right.js';
import UserCheck from 'lucide-react/dist/esm/icons/user-check.js';
import History from 'lucide-react/dist/esm/icons/history.js';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { CareTeamBadge } from '@/components/organization/CareTeamBadge';
import { SummarySection } from '@/components/chronicle/ChartSummaryLists';
import { cn } from '@/lib/utils';

/**
 * Normalize a team field that may be either a nested object or flat fields
 * from list serializers.
 */
function normalizeTeam(team, nameFallback, idFallback) {
  if (!team) {
    if (!nameFallback) return null;
    return { id: idFallback || nameFallback, name: nameFallback };
  }
  if (typeof team === 'string') {
    if (!nameFallback) return null;
    return { id: team, name: nameFallback };
  }
  if (!team.name && nameFallback) {
    return { ...team, name: nameFallback };
  }
  return team;
}

/**
 * PatientCareTeamCard component.
 *
 * @param {Object} props
 * @param {Object} props.encounter - The encounter object with care team data
 * @param {Object} props.encounter.primary_team - Current primary team { id, name, code }
 * @param {Object} props.encounter.admitted_by_team - Original admitting team { id, name, code }
 * @param {Array} props.encounter.care_team_assignments - Consulting/co-managing teams
 * @param {string} props.className - Additional CSS classes
 */
export function PatientCareTeamCard({ encounter, className }) {
  if (!encounter) {
    return null;
  }

  const { care_team_assignments = [] } = encounter;
  const primary_team = normalizeTeam(
    encounter.primary_team,
    encounter.primary_team_name,
    encounter.primary_team_id,
  );
  const admitted_by_team = normalizeTeam(
    encounter.admitted_by_team,
    encounter.admitted_by_team_name,
    encounter.admitted_by_team_id,
  );

  // Check if patient was transferred (admitted_by_team differs from primary_team)
  const wasTransferred =
    admitted_by_team &&
    primary_team &&
    admitted_by_team.id !== primary_team.id;

  // Filter active consulting teams
  const activeConsults = care_team_assignments.filter(
    (a) => a.is_active && (a.status === 'active' || a.status === 'accepted')
  );

  // No teams assigned
  if (!primary_team && activeConsults.length === 0) {
    return (
      <Card className={cn('border-border', className)}>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base font-heading">
            <Users aria-hidden="true" className="size-4" />
            Care Team
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">No care team assigned</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className={cn('border-border', className)}>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base font-heading">
          <Users aria-hidden="true" className="size-4" />
          Care Team
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Primary Team */}
        {primary_team && (
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <UserCheck aria-hidden="true" className="size-4 text-primary" />
              <span className="font-heading text-sm font-semibold text-foreground">
                Primary Team
              </span>
            </div>
            <p className="font-medium text-foreground pl-6">{primary_team.name}</p>
            {primary_team.code && (
              <p className="font-mono text-xs text-muted-foreground pl-6">
                {primary_team.code}
              </p>
            )}
          </div>
        )}

        {/* Transfer History */}
        {wasTransferred && (
          <div className="flex flex-wrap items-center gap-2 text-sm pl-6 py-2 [overflow-wrap:anywhere]">
            <History aria-hidden="true" className="size-4 text-muted-foreground" />
            <span className="text-muted-foreground">Originally admitted by:</span>
            <span className="font-medium">{admitted_by_team.name}</span>
            <ArrowRight aria-hidden="true" className="size-3 text-muted-foreground mx-1" />
            <span className="text-xs text-muted-foreground">Transferred</span>
          </div>
        )}

        {/* Consulting Teams */}
        {activeConsults.length > 0 && (
          <div className="space-y-2">
            <span className="font-heading text-sm font-semibold text-foreground">
              Consulting Teams
            </span>
            <div className="flex flex-wrap gap-2 pl-0">
              {activeConsults.map((consult) => (
                <CareTeamBadge
                  key={consult.id}
                  role={consult.role || 'consulting'}
                  teamName={consult.team?.name || consult.team_name}
                  size="sm"
                />
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Compact version for sidebar use.
 */
export function PatientCareTeamCompact({ encounter, compact = false, className }) {
  if (!encounter) {
    return null;
  }

  const { care_team_assignments = [] } = encounter;
  const primary_team = normalizeTeam(
    encounter.primary_team,
    encounter.primary_team_name,
    encounter.primary_team_id,
  );
  const admitted_by_team = normalizeTeam(
    encounter.admitted_by_team,
    encounter.admitted_by_team_name,
    encounter.admitted_by_team_id,
  );

  const wasTransferred =
    admitted_by_team &&
    primary_team &&
    admitted_by_team.id !== primary_team.id;

  const activeConsults = care_team_assignments.filter(
    (a) => a.is_active && (a.status === 'active' || a.status === 'accepted')
  );

  if (compact) {
    const teamCount = (primary_team ? 1 : 0) + activeConsults.length;
    return (
      <SummarySection
        title="Care Team"
        count={teamCount}
        emptyText="No care team assigned"
      >
        <div className="chart-care-team">
          {primary_team && (
            <div className="chart-care-primary">
              <span className="chart-care-dot" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="chart-item-name">{primary_team.name}</p>
                {wasTransferred && (
                  <p className="chart-item-meta">from {admitted_by_team.name}</p>
                )}
              </div>
            </div>
          )}
          {activeConsults.length > 0 && (
            <ul className="chart-care-consults">
              {activeConsults.slice(0, 3).map((consult) => (
                <li key={consult.id} className="chart-care-consult">
                  <span className="chart-item-meta">Consulting</span>
                  <span className="chart-item-name">{consult.team?.name || consult.team_name}</span>
                </li>
              ))}
              {activeConsults.length > 3 && (
                <li className="chart-item-meta">
                  +{activeConsults.length - 3} more consulting
                </li>
              )}
            </ul>
          )}
        </div>
      </SummarySection>
    );
  }

  if (!primary_team && activeConsults.length === 0) {
    return (
      <div className={cn('text-sm text-muted-foreground', className)}>
        No care team assigned
      </div>
    );
  }

  return (
    <section className={className}>
      <header className="flex items-center justify-between mb-3">
        <h3 className="font-heading text-sm font-semibold text-foreground">
          Care Team
        </h3>
        {activeConsults.length > 0 && (
          <Badge variant="secondary" className="text-xs">
            +{activeConsults.length} consulting
          </Badge>
        )}
      </header>

      <div className="space-y-2">
        {/* Primary Team */}
        {primary_team && (
          <div className="flex items-center gap-2 py-1">
            <UserCheck aria-hidden="true" className="size-4 text-primary shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">
                {primary_team.name}
              </p>
              {wasTransferred && (
                <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  from {admitted_by_team.name}
                </p>
              )}
            </div>
          </div>
        )}

        {/* Consulting Teams */}
        {activeConsults.length > 0 && (
          <ul className="divide-y divide-border">
            {activeConsults.slice(0, 3).map((consult) => (
              <li
                key={consult.id}
                className="flex items-center gap-2 py-2"
              >
                <CareTeamBadge
                  role={consult.role || 'consulting'}
                  teamName={consult.team?.name || consult.team_name}
                  size="sm"
                  showIcon={false}
                />
              </li>
            ))}
            {activeConsults.length > 3 && (
              <li className="text-xs text-muted-foreground text-center py-1">
                +{activeConsults.length - 3} more
              </li>
            )}
          </ul>
        )}
      </div>
    </section>
  );
}

export default PatientCareTeamCard;
