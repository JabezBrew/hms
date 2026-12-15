const INLINE_EXPANDABLE_NOTE_TYPES = new Set([
  'doctor_note',
  'progress_note',
  'soap_note',
  'nursing_note',
  'allied_health_note',
  'admission_note',
  'discharge_note',
  'consult_note',
  'consult',
  'procedure',
]);

const normalizeExpansionId = (value) => {
  if (value === null || value === undefined) {
    return null;
  }

  return String(value);
};

const hasStructuredDetail = (data) => (
  Boolean(data)
  && typeof data === 'object'
  && !Array.isArray(data)
  && Object.keys(data).length > 0
);

const hasLongTextDetail = (content) => (
  typeof content === 'string'
  && content.trim().length > 150
);

export const hasEntryDetailContent = (entry) => {
  if (!entry) {
    return false;
  }

  if (hasStructuredDetail(entry.data)) {
    return true;
  }

  return hasLongTextDetail(entry.content);
};

export const isInlineExpandableNoteEntry = (entry) => (
  INLINE_EXPANDABLE_NOTE_TYPES.has(entry?.type)
  && hasEntryDetailContent(entry)
);

export const getInitialExpandedNoteIds = ({ entries = [] }) => {
  const newest = entries.find(entry => entry.id != null && isInlineExpandableNoteEntry(entry));
  return new Set(newest ? [String(newest.id)] : []);
};

export {
  INLINE_EXPANDABLE_NOTE_TYPES,
  normalizeExpansionId,
};
