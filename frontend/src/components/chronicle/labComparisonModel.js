import { reportRows, readingUnit } from './labReportRows';

export function released(row) {
  return row?.test_id && row.value != null && ['verified', 'corrected'].includes(row.status)
    && row.verified_at && Number.isFinite(Date.parse(row.verified_at));
}

export function labMembers(entry) {
  if (entry.type !== 'lab_result' || !entry.data) return [];
  return entry.data.panelReadings || [{ ...entry.data, id: entry.id }];
}

function panelIdentity(row) {
  return row.panels?.length && row.panels.every(panel => panel.id)
    ? JSON.stringify(row.panels.map(panel => panel.id).sort()) : null;
}

// Timeline events can overlap at cursor boundaries. Match by the recorded
// identities, never a current display label or a coincident date.
export function comparisonReports(selected, pages, patientId) {
  const members = labMembers(selected).filter(released);
  const [target] = members;
  if (!target) return [];
  const panel = selected.data.panelReadings && panelIdentity(target);
  const selectedIds = new Set(members.map(row => row.id));
  const reports = [];
  const seen = new Set();
  const collections = new Map();
  function add(row) {
    if (!row.id || seen.has(row.id) || (row.patient_id && row.patient_id !== patientId)) return;
    // A more recent observation can revoke a previously released value.
    seen.add(row.id);
    if (!released(row)) return;
    if (panel ? panelIdentity(row) !== panel : row.test_id !== target.test_id) return;
    const collection = panel && row.order_id && row.specimen_id
      ? JSON.stringify([row.order_id, row.specimen_id, row.collected_at]) : null;
    let report = collection && collections.get(collection);
    if (!report || report.tests.has(row.test_id)) {
      report = { id: row.id, time: row.verified_at, tests: new Map(), selected: false };
      reports.push(report);
      if (collection) collections.set(collection, report);
    }
    report.tests.set(row.test_id, row);
    if (selectedIds.has(row.id)) report.selected = true;
    if (Date.parse(row.verified_at) > Date.parse(report.time)) report.time = row.verified_at;
  }
  for (const page of pages) {
    for (const entry of page.results) {
      if (entry.patient_id && entry.patient_id !== patientId) continue;
      for (const row of labMembers(entry)) add(row);
    }
  }
  // A historic anchor can fall beyond the newest cursor page.
  if (pages.at(-1)?.has_next) members.forEach(add);
  return reports.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
}

export function comparisonRows(reports) {
  const rows = new Map();
  const multipleTests = reports.some(item => item.tests.size > 1);
  for (const report of reports) {
    for (const test of report.tests.values()) {
      const components = reportRows(test.value);
      const label = test.test_name || 'Result';
      const readings = components || [{ name: label, value: [test.value, readingUnit(test.unit)].filter(v => v != null && v !== '').join(' ') || 'Blank text' }];
      for (const reading of readings) {
        const key = JSON.stringify([test.test_id, components ? reading.name.toLowerCase() : null]);
        const name = components && multipleTests
          ? label + ' · ' + reading.name : reading.name;
        if (!rows.has(key)) rows.set(key, { key, name, cells: new Map() });
        rows.get(key).cells.set(report.id, { value: reading.value, test, component: Boolean(components) });
      }
    }
  }
  return Array.from(rows.values());
}

// Preserve recorded facts even when a lab revised its catalogue. Never draw
// a continuous series or convert measurements across incomparable definitions.
export function differentDefinitions(reports) {
  const seen = new Map();
  for (const report of reports) {
    for (const test of report.tests.values()) {
      const definition = test.ordered_definition;
      const key = JSON.stringify([definition?.state, definition?.catalog_version,
        definition?.code, definition?.specimen_type, test.specimen_type, test.unit, test.test_name]);
      if (seen.has(test.test_id) && seen.get(test.test_id) !== key) return true;
      seen.set(test.test_id, key);
    }
  }
  return false;
}
