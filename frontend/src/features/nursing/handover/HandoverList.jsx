import { Button } from '@/components/ui/button';

export function HandoverList({ admissionId, canWrite, locked, onStart, onListFilter, onHistoryScope, includeVoided, allHistory, list, onSelect, outpatient, canRecord }) {
  return <aside className="grid min-w-0 content-start gap-2">
    <div className="flex flex-wrap gap-2">
      {canRecord && canWrite && <Button type="button" size="sm" disabled={locked} onClick={() => onStart('record')}>Record handover</Button>}
      <Button type="button" size="sm" variant="outline" disabled={locked} onClick={onListFilter}>{includeVoided ? 'Hide voided reports' : 'Show voided reports'}</Button>
      {admissionId && <Button type="button" size="sm" variant="outline" disabled={locked} onClick={onHistoryScope}>{allHistory ? 'Selected admission history' : 'All patient handover history'}</Button>}
    </div>
    <p className="text-xs text-muted-foreground">{outpatient ? 'Selected outpatient consultation' : allHistory || !admissionId ? 'History across this patient’s authorized wards.' : 'Selected admission history.'}</p>
    <ul className="grid min-w-0 gap-2">{list.data?.rows.map((row) => <li key={row.id}>
      <Button type="button" variant="outline" disabled={locked} className="h-auto w-full justify-start whitespace-normal px-3 py-3 text-left" onClick={() => onSelect(row.id)}>
        <span>{row.shift_date} · {row.shift_type}<span className="block text-xs font-normal text-muted-foreground">{row.author_display_name}{row.ward_name ? ` · ${row.ward_name}` : ''} · {row.status} · Revision {row.revision}{admissionId && row.admission_case_id !== admissionId ? ' · Earlier admission' : ''}</span></span>
      </Button>
    </li>)}</ul>
    {list.data?.rows.length === 0 && <p className="text-sm text-muted-foreground">No handovers in this view.</p>}
    {list.controls}
  </aside>;
}
