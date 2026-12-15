import { describe, expect, it } from 'vitest';

import {
  getInitialExpandedNoteIds,
  hasEntryDetailContent,
  isInlineExpandableNoteEntry,
} from '../chronicleNoteUtils';

describe('chronicleNoteUtils', () => {
  it('auto-expands the newest detailed note on the all filter', () => {
    const expanded = getInitialExpandedNoteIds({
      activeFilter: 'all',
      entries: [
        { id: 1, type: 'vitals', data: { heart_rate: 85 } },
        { id: 2, type: 'progress_note', data: { assessment: 'Stable overnight' } },
        { id: 3, type: 'progress_note', content: 'Brief note' },
      ],
    });

    expect([...expanded]).toEqual(['2']);
  });

  it('opens just the newest note, skipping amendment links', () => {
    const expanded = getInitialExpandedNoteIds({
      entries: [
        { id: 'amendment', type: 'note_amendment', data: { version: 2 } },
        { id: 'note-1', type: 'progress_note', data: { subjective: 'Pain improved' } },
        { id: 'note-2', type: 'consult_note', content: 'x'.repeat(200) },
        { id: 'note-3', type: 'vitals', data: { blood_pressure: '120/80' } },
        { id: 'note-4', type: 'progress_note', content: 'Short' },
      ],
    });

    expect([...expanded]).toEqual(['note-1']);
  });

  it('recognizes which entries can be opened inline', () => {
    expect(isInlineExpandableNoteEntry({
      id: 'note-1',
      type: 'progress_note',
      data: { plan: 'Continue observation' },
    })).toBe(true);

    expect(isInlineExpandableNoteEntry({
      id: 'entry-2',
      type: 'vitals',
      data: { heart_rate: 90 },
    })).toBe(false);
  });

  it('only treats long text or structured note data as detail content', () => {
    expect(hasEntryDetailContent({
      type: 'progress_note',
      content: 'x'.repeat(151),
    })).toBe(true);

    expect(hasEntryDetailContent({
      type: 'progress_note',
      data: { assessment: 'Doing well' },
    })).toBe(true);

    expect(hasEntryDetailContent({
      type: 'progress_note',
      content: 'Short note',
    })).toBe(false);
  });
});
