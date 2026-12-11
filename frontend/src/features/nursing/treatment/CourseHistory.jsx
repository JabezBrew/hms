import { useLayoutEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { DOSE_STATUS, SUPPLY_STATUS, label, utcTime } from './model';
import { useTreatmentEvidence } from './hooks';

const firstPage = { status: 'all', cursors: [null] };

function DoseRecord({ row }) {
  const original = row.original_request_membership;
  return <article className="grid gap-2 rounded-xl border p-4 text-sm"><div className="flex flex-wrap items-center gap-2"><span className="font-medium">{utcTime(row.scheduled_at)}</span><Badge variant="outline">{row.status === 'administered' ? 'Given' : label(row.status)}</Badge>{row.local_stop_id && <Badge variant="secondary">Retired by admission-course stop</Badge>}</div><p>{row.is_dispensed ? 'Supplied dose' : 'Not recorded as supplied'}{row.dispensed_stock_quantity !== null && row.dispensed_stock_unit ? ` · Saved physical issue: ${row.dispensed_stock_quantity} ${row.dispensed_stock_unit}` : row.is_dispensed ? ' · Physical quantity not recorded' : ''}</p>{row.prescription_held && <p>Prescription hold remains recorded.</p>}{row.prn_indication && <p className="whitespace-pre-wrap break-words">As-needed indication: {row.prn_indication}</p>}{row.reason_not_given && <p className="whitespace-pre-wrap break-words">Recorded reason: {row.reason_not_given}</p>}{row.administration_notes && <p className="whitespace-pre-wrap break-words">Recorded notes: {row.administration_notes}</p>}{row.outcome_recorded_at && <p className="text-xs text-muted-foreground">Outcome recorded by {row.outcome_recorded_by_display_name || 'Author unavailable'} · {utcTime(row.outcome_recorded_at)}</p>}{original && <div className="grid gap-1 border-t pt-2 text-xs text-muted-foreground"><p>Original command membership: {utcTime(original.scheduled_at)} · {label(original.status_at_command)} · {original.was_dispensed ? 'supplied then' : 'not supplied then'}.</p><p>The outcome above is current evidence. This separate membership snapshot records the original command state.</p>{original.scheduled_stock_policy && <p>Captured original stock basis: {original.scheduled_stock_policy.stock_units_per_dose} {original.scheduled_stock_policy.stock_unit} per dose.</p>}</div>}</article>;
}
function SupplyRecord({ row }) {
  return <article className="grid gap-2 rounded-xl border p-4 text-sm"><div className="flex flex-wrap items-center gap-2"><span className="font-medium">{label(row.kind)}</span><Badge variant="outline">{label(row.status)}</Badge></div><p>{utcTime(row.coverage_start)}, included, to {utcTime(row.coverage_end)}, excluded.</p><dl className="grid grid-cols-3 gap-3"><div><dt className="text-xs text-muted-foreground">Requested doses</dt><dd className="font-medium tabular-nums">{row.requested_dose_count}</dd></div><div><dt className="text-xs text-muted-foreground">Supplied doses</dt><dd className="font-medium tabular-nums">{row.dispensed_dose_count}</dd></div><div><dt className="text-xs text-muted-foreground">Scheduled, unsupplied</dt><dd className="font-medium tabular-nums">{row.remaining_scheduled_unsupplied_dose_count}</dd></div></dl><p className="text-xs text-muted-foreground">Recorded {utcTime(row.created_at)}{row.dispensed_at ? ` · Supply recorded ${utcTime(row.dispensed_at)}` : ''}. Physical issue remains the pharmacy workflow.</p></article>;
}
export function OriginalCourseHistory(props) {
  const [navigation, setNavigation] = useState(firstPage);
  return <CourseHistory {...props} kind="doses" navigation={navigation} onNavigate={setNavigation} />;
}

export function CourseHistory({ kind, scope, proof, enabled, onDenied, requestId, navigation = firstPage, onNavigate }) {
  const { status, cursors } = navigation;
  const cursor = cursors.at(-1); const query = { limit: 25, ...(cursor ? { cursor } : {}), ...(status !== 'all' ? { status } : {}), ...(kind === 'doses' && requestId ? { request_id: requestId } : {}) };
  const result = useTreatmentEvidence(kind, scope, proof, query, enabled);
  const denied = result.error?.status === 403;
  useLayoutEffect(() => { if (denied) onDenied(); }, [denied, onDenied]);
  const cycle = result.data?.next && cursors.includes(result.data.next);
  const statuses = kind === 'doses' ? DOSE_STATUS : SUPPLY_STATUS;
  return <section className="grid min-w-0 gap-4" aria-label={kind === 'doses' ? 'Course dose history' : 'Course supply history'}>
    {requestId && <p className="text-sm text-muted-foreground">Showing the original command's member records. Current outcomes and immutable membership are displayed separately.</p>}
    <div className="grid max-w-xs gap-2"><Label htmlFor={`course-${kind}-status`}>{kind === 'doses' ? 'Dose outcome filter' : 'Supply status filter'}</Label><Select value={status} onValueChange={(value) => onNavigate({ status: value, cursors: firstPage.cursors })}><SelectTrigger id={`course-${kind}-status`}><SelectValue /></SelectTrigger><SelectContent><SelectGroup><SelectItem value="all">All statuses</SelectItem>{statuses.map((value) => <SelectItem key={value} value={value}>{value === 'administered' ? 'Given' : label(value)}</SelectItem>)}</SelectGroup></SelectContent></Select></div>
    {denied ? <p role="alert">Current course access was denied.</p> : result.isError || cycle ? <div className="grid gap-2"><p role="alert">This history page could not be confirmed. Earlier pages are not a complete history.</p><Button type="button" variant="outline" onClick={() => result.refetch()}>Refresh history page</Button></div> : !result.isFetchedAfterMount || result.isFetching ? <p role="status">Loading course history…</p> : result.data.rows.length === 0 ? <p className="text-sm text-muted-foreground">No records match this history filter.</p> : <div className="grid gap-3">{result.data.rows.map((row) => kind === 'doses' ? <DoseRecord key={row.id} row={row} /> : <SupplyRecord key={row.id} row={row} />)}</div>}
    <div className="flex flex-wrap items-center gap-3"><Button type="button" size="sm" variant="outline" disabled={result.isFetching || cursors.length === 1} onClick={() => onNavigate({ status, cursors: cursors.slice(0, -1) })}>Previous history page</Button><span className="text-xs text-muted-foreground">Page {cursors.length} · total pages unknown</span><Button type="button" size="sm" variant="outline" disabled={result.isFetching || result.isError || cycle || !result.data?.next} onClick={() => onNavigate({ status, cursors: [...cursors, result.data.next] })}>Next history page</Button><Button type="button" size="sm" variant="outline" disabled={result.isFetching} onClick={() => result.refetch()}>Refresh current history page</Button></div>
  </section>;
}
