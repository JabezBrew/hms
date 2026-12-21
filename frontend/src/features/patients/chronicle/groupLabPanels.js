// Group only adjacent events from the same collection. Intervening events,
// repeat tests and later releases keep their own positions in the timeline.
function panelKey(row) {
  const data = row.data;
  if (row.type !== 'lab_result' || !data?.order_id || !data.specimen_id || !data.test_id
    || !Array.isArray(data.panels) || !data.panels.length || !data.panels.every(panel => panel?.id && panel.name)
    || !row.timestamp || !Number.isFinite(Date.parse(row.timestamp))) return null;
  return JSON.stringify([row.patient_id ?? data.patient_id, row.encounter_id, row.visit_id,
    row.author_id, row.author, data.order_id, data.specimen_id, data.collected_at,
    new Date(row.timestamp).toDateString(), data.panels.map(panel => panel.id).sort()]);
}

export function groupLabPanels(rows) {
  const output = [];
  let lastKey;
  let tests;
  for (const row of rows) {
    const key = panelKey(row);
    if (!key) {
      output.push(row);
      lastKey = null;
      continue;
    }
    const { data } = row;
    const reading = { ...data, id: row.id };
    if (lastKey === key && !tests.has(data.test_id)) {
      output.at(-1).data.panelReadings.push(reading);
      tests.add(data.test_id);
    } else {
      const title = data.panels.map(panel => panel.name).join(' · ');
      output.push({ ...row, title, data: { test_name: title, panelReadings: [reading] } });
      tests = new Set([data.test_id]);
    }
    lastKey = key;
  }
  return output;
}
