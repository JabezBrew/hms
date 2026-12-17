// Only the validated page knows which doses the caller will see. Keep this
// association private to that response, including its window's completion list.
const pages = new WeakMap();

export function bindMedicationPage(response, rows, onComplete) {
  pages.set(response, { rows, onComplete });
}

export function medicationPageEvidence(response, query, references) {
  const page = pages.get(response);
  pages.delete(response);
  const rows = page?.rows ?? [];
  // The generic reference budget is 100. Reserve a separate bounded pass for
  // every visible dose, independent of its many prescription and supply IDs.
  // Existing PRN and scheduling reviews also use admission/patient scope.
  const context = ({ patient_id, admission_case_id }) => ({ patient_id, admission_case_id });
  return {
    onComplete: page?.onComplete,
    related: Promise.all([
      references({ ids: rows.map(row => row.id) }),
      references(context(query ?? {}), rows.map(context)),
    ]).then(([doses, contexts]) => doses.concat(contexts)),
  };
}
