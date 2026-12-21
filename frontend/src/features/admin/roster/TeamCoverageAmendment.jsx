import { useId, useLayoutEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { PageState } from '@/shared/components/page/PageState';
import { rosterApi } from './api';
import { RosterPageControls, RosterReadState, RosterTable } from './RosterControls';
import { RosterSelect } from './RosterForms';
import { isRosterDenial, rosterKey, useRosterPage } from './queries';

function ReplacementPractitioners({ members }) {
  return <ul aria-label="Replacement practitioners">
    {members.map(member => <li key={member.membership_id}>{member.practitioner_name}</li>)}
  </ul>;
}

function CoverageReviewState({ review, error, denied, refetch }) {
  if (error) return denied ? null : <PageState variant="error" title="Coverage could not be reviewed" action={refetch} fullHeight={false} />;
  if (!review) return <PageState variant="loading" title="Loading current team coverage" fullHeight={false} />;
  return <RosterTable rows={review.entries} label="Current team coverage" />;
}

export function TeamCoverageAmendment({ departmentId, teamShiftId, scope, onDenied, onReview, onClose, disabled }) {
  const reasonId = useId();
  const [replacement, setReplacement] = useState(null);
  const [reason, setReason] = useState('');
  const teams = useRosterPage({ scope, key: ['teams', departmentId], onDenied,
    request: (cursor, signal) => rosterApi.teams(departmentId, { cursor }, signal) });
  const query = useQuery({
    queryKey: rosterKey(scope, 'team-coverage', departmentId, teamShiftId, replacement?.id ?? null),
    queryFn: ({ signal }) => rosterApi.teamCoverage(departmentId, teamShiftId, replacement?.id, signal),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
  });
  const denied = isRosterDenial(query.error);
  useLayoutEffect(() => { if (denied) onDenied(); }, [denied, onDenied]);
  const review = query.isFetchedAfterMount && !query.isFetching && !query.isError ? query.data : null;
  const candidate = review?.replacement;
  const selected = teams.rows.some(team => team.id === replacement?.id);
  const text = reason.trim();
  const canReview = !disabled && candidate && text;
  const submit = event => {
    event.preventDefault();
    if (!canReview) return;
    onReview({
      action: 'amend_team_coverage',
      entryId: teamShiftId,
      body: { expected_revision: review.revision, replacement_team_id: candidate.team_id, members: candidate.members, reason: text },
      evidence: <>
        <p>Replacement coverage starts when confirmed or when the shift begins, whichever comes later.</p>
        <RosterTable rows={review.entries} label="Current team coverage" />
        <p className="font-medium">{candidate.team_name}</p>
        <ReplacementPractitioners members={candidate.members} />
        <p>{text}</p>
      </>,
    });
  };
  return <form className="grid min-w-0 grid-cols-1 gap-3 rounded-xl border p-4 [overflow-wrap:anywhere]" onSubmit={submit}>
    <h2 className="font-heading text-lg font-medium">Amend team coverage</h2>
    <RosterReadState page={teams} label="replacement teams" empty="No teams are available.">
      <RosterSelect label="Replacement team" value={selected ? replacement.id : ''} disabled={disabled}
        onChange={event => setReplacement(teams.rows.find(row => row.id === event.target.value) ?? null)}>
        <option value="">Choose a team</option>
        {teams.rows.map(team => <option key={team.id} value={team.id}>{team.name} ({team.code})</option>)}
      </RosterSelect>
    </RosterReadState>
    {replacement && !selected && <p>Selected team · {replacement.name}</p>}
    <RosterPageControls page={teams} label="Replacement teams" disabled={disabled} />
    <CoverageReviewState {...{ review, denied }} error={query.isError} refetch={query.refetch} />
    {candidate && <>
      <ReplacementPractitioners members={candidate.members} />
      <div className="grid gap-2"><Label htmlFor={reasonId}>Amendment reason</Label>
        <Textarea id={reasonId} required maxLength={255} value={reason} disabled={disabled}
          onChange={event => setReason(event.target.value)} /></div>
    </>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" onClick={onClose}>Back</Button>
      <Button type="submit" disabled={!canReview}>Review coverage amendment</Button>
    </div>
  </form>;
}
