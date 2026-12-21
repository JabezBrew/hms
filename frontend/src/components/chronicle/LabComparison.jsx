import { createContext, useContext, useMemo, useRef, useState } from 'react';
import { useIsMobile } from '@/hooks/use-mobile';
import ChartLine from 'lucide-react/dist/esm/icons/chart-line.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { usePatientChronicleTimeline } from '@/features/patients/hooks/usePatientQueries';
import { useChronicleClinicalPermissions } from '@/features/patients/chronicle/clinicalPermissions';
import { comparisonReports, comparisonRows, differentDefinitions, labMembers, released } from './labComparisonModel';
import './LabComparison.css';

const ComparisonContext = createContext(null);

export function LabComparisonProvider({ patientId, labs, entries, children }) {
  const scope = useMemo(() => {
    if (!patientId) return null;
    const single = new Set();
    for (const lab of labs || []) {
      if (lab.id && Array.isArray(lab.previous) && !lab.previous.length) single.add(lab.id);
    }
    const seen = new Map();
    for (const entry of entries || []) {
      for (const row of labMembers(entry)) {
        if (!released(row)) continue;
        const other = seen.get(row.test_id);
        if (other && other !== row.id) {
          single.delete(row.id);
          single.delete(other);
        }
        seen.set(row.test_id, row.id);
      }
    }
    return { patientId, single };
  }, [patientId, labs, entries]);
  return <ComparisonContext.Provider value={scope}>{children}</ComparisonContext.Provider>;
}

export function LabComparisonButton({ entry }) {
  const scope = useContext(ComparisonContext);
  if (!scope || (entry.patient_id && entry.patient_id !== scope.patientId)) return null;
  const members = labMembers(entry).filter(released);
  if (!members.length || members.every(row => scope.single.has(row.id))) return null;
  return <CompareAction key={scope.patientId + ':' + entry.id} patientId={scope.patientId} entry={entry} />;
}

function CompareAction({ patientId, entry }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const title = entry.data.test_name || entry.title || 'Lab result';
  return (
    <>
      <button type="button" ref={trigger} className="lab-compare-trigger" aria-label={'Compare ' + title}
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <ChartLine size={14} aria-hidden="true" />Compare
      </button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent className="lab-compare-dialog" onCloseAutoFocus={event => {
            event.preventDefault();
            trigger.current?.focus({ preventScroll: true });
          }}>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>Verified and corrected results across visits · Newest first</DialogDescription>
            <LabHistory patientId={patientId} entry={entry} />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function LabHistory({ patientId, entry }) {
  const { can_view_full_clinical: fullClinical } = useChronicleClinicalPermissions();
  const query = usePatientChronicleTimeline(patientId, { type: 'labs', limit: 50, fullClinical });
  const reports = useMemo(() => comparisonReports(entry, query.data?.pages || [], patientId),
    [entry, query.data, patientId]);
  if (query.error) return (
    <div role="alert">Couldn’t load lab history. <button type="button" onClick={() => query.refetch()}>Retry</button></div>
  );
  if (!query.data) return <p role="status">Loading lab history…</p>;
  return (
    <>
      {differentDefinitions(reports) && (
        <p className="text-sm">Test definitions, specimens or units differ. Check the original reports before comparing.</p>
      )}
      {!reports.length ? <p>No matching released results available.</p> : <ComparisonTable reports={reports} />}
      <div className="lab-compare-footer">
        <span role="status">{reports.length === 1 ? '1 report shown' : reports.length + ' reports loaded'}</span>
        {query.hasNextPage && (
          <button type="button" disabled={query.isFetching} onClick={() => query.fetchNextPage({ cancelRefetch: false })}>
            {query.isFetchingNextPage ? 'Loading…' : 'Check older labs'}
          </button>
        )}
      </div>
    </>
  );
}

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

function ComparisonTable({ reports }) {
  const tiny = useIsMobile('(width < 24rem)');
  const narrow = useIsMobile('(width < 45rem)');
  const size = tiny ? 1 : narrow ? 2 : 3;
  const [start, setStart] = useState(null);
  const selected = reports.findIndex(report => report.selected);
  const last = Math.max(0, reports.length - size);
  const offset = Math.min(start ?? Math.max(0, selected - size + 1), last);
  const visible = reports.slice(offset, offset + size);
  const rows = useMemo(() => comparisonRows(reports), [reports]);
  return (
    <>
      {last > 0 && (
        <div className="lab-compare-footer">
          <span aria-live="polite">{offset + 1}–{offset + visible.length} of {reports.length}</span>
          <div className="lab-compare-paging">
            <button type="button" disabled={!offset} onClick={() => setStart(offset - 1)}>← Newer</button>
            <button type="button" disabled={offset === last} onClick={() => setStart(offset + 1)}>Older →</button>
          </div>
        </div>
      )}
      <div className="lab-compare-scroll" role="region" aria-label="Result comparison" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Reading</th>
              {visible.map(report => (
                <th key={report.id} scope="col" data-selected={report.selected || undefined}>
                  {report.selected && <span className="lab-selected">Selected</span>}
                  <time dateTime={report.time}>{date.format(new Date(report.time))}<small>{time.format(new Date(report.time))}</small></time>
                  {Array.from(report.tests.values()).some(row => row.is_critical) && <strong>Critical</strong>}
                  {Array.from(report.tests.values()).some(row => row.status === 'corrected') && <small>Corrected</small>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.key}>
                <th scope="row">{row.name}</th>
                {visible.map(report => (
                  <td key={report.id} data-selected={report.selected || undefined}>
                    <ComparisonCell cell={row.cells.get(report.id)} report={report} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.some(row => visible.some(report => !row.cells.has(report.id))) && (
        <small className="text-muted-foreground">— No reading in this report</small>
      )}
    </>
  );
}

function ComparisonCell({ cell, report }) {
  if (!cell) return <span aria-label="Not reported">—</span>;
  const { value, test, component } = cell;
  return (
    <>
      {value}
      {component && test.unit && <small>Report unit: {test.unit}</small>}
      {report.tests.size > 1 && test.status === 'corrected' && <small>Corrected</small>}
      {report.tests.size > 1 && test.is_critical && <strong>{component ? 'Critical report' : 'Critical'}</strong>}
      {test.verified_at !== report.time && <small>{new Date(test.verified_at).toLocaleString()}</small>}
    </>
  );
}
