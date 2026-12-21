import { useMemo } from 'react';
import { diffWordsWithSpace } from 'diff';
import { versionSections } from '../versionSections';

// Combine replacements separated only by spaces into one old phrase and
// one new phrase. Keep line breaks and all untouched words in place.
function phrases(parts) {
  const result = [];
  let oldText = '';
  let newText = '';
  function flush() {
    if (oldText) result.push({ removed: true, value: oldText });
    if (newText) result.push({ added: true, value: newText });
    oldText = newText = '';
  }
  for (const part of parts) {
    if (part.removed) oldText += part.value;
    else if (part.added) newText += part.value;
    else if ((oldText || newText) && /^ +$/.test(part.value)) {
      oldText += part.value;
      newText += part.value;
    } else {
      flush();
      result.push(part);
    }
  }
  flush();
  return result;
}

function compare(before, after, deadline) {
  // All sections share a single budget. Keep complete old and new text if
  // a large rewrite exceeds it, even on a slow workstation.
  const remaining = deadline - performance.now();
  const changes = remaining > 0 && before && after
    ? diffWordsWithSpace(before, after, { maxEditLength: 300, timeout: Math.ceil(remaining) })
    : null;
  const parts = changes ?? [{ removed: true, value: before }, { added: true, value: after }];
  let offset = 0;
  return phrases(parts).map(({ value, added, removed }) => {
    if (!value) return null;
    const key = offset;
    offset += value.length;
    if (removed) {
      return <del key={key} className="rounded bg-[var(--chronicle-rose-bg)] px-1 text-[var(--chronicle-rose-foreground)]">
        <span className="sr-only">Removed text. </span>{value}<span className="sr-only"> End of removed text. </span>
      </del>;
    }
    if (added) {
      return <ins key={key} className="[del+&]:ml-1 rounded bg-[var(--chronicle-emerald-bg)] px-1 text-[var(--chronicle-emerald-foreground)] underline-offset-2">
        <span className="sr-only">Added text. </span>{value}<span className="sr-only"> End of added text. </span>
      </ins>;
    }
    return <span key={key}>{value}</span>;
  });
}

function fieldText(field, other) {
  if (!field) return '';
  const { value } = field;
  if (typeof value === 'string' && value.trim() && (!other || (typeof other.value === 'string' && other.value.trim()))) return value;
  return JSON.stringify(value);
}

function compareSections(before, after) {
  const deadline = performance.now() + 30;
  const older = versionSections(before)?.fields;
  const newer = versionSections(after)?.fields;
  if (older && newer) {
    const changes = [];
    const unchanged = [];
    for (const path of new Set([...older.keys(), ...newer.keys()])) {
      const left = older.get(path);
      const right = newer.get(path);
      const label = (right || left).label;
      const from = fieldText(left, right);
      const to = fieldText(right, left);
      if (from === to) unchanged.push({ path, label, value: to });
      else changes.push({ path, label, parts: compare(from, to, deadline) });
    }
    if (changes.length) return { changes, unchanged };
  }
  return { changes: [{ path: 'note', parts: compare(before, after, deadline) }], unchanged: [] };
}

export default function NoteVersionChanges({ before, after }) {
  const result = useMemo(() => before === after ? null : compareSections(before, after), [before, after]);
  if (!result) return <p>No change to the recorded text.</p>;
  const { changes, unchanged } = result;
  return <div className="space-y-3 text-sm [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {changes[0].label && <span className="mr-auto font-medium text-foreground">
        {changes.length} {changes.length === 1 ? 'section' : 'sections'} changed
      </span>}
      <span className="rounded bg-[var(--chronicle-rose-bg)] px-1.5 py-0.5 text-[var(--chronicle-rose-foreground)] line-through">Removed</span>
      <span className="rounded bg-[var(--chronicle-emerald-bg)] px-1.5 py-0.5 text-[var(--chronicle-emerald-foreground)] underline underline-offset-2">Added</span>
    </div>
    {changes.map(({ path, label, parts }) => (
      <div key={path} className="space-y-1">
        {label && <h5 className="font-semibold">{label}</h5>}
        <div className="whitespace-pre-wrap leading-relaxed">{parts}</div>
      </div>
    ))}
    {unchanged.length > 0 && <details className="space-y-2 border-t pt-2">
      <summary className="cursor-pointer py-1 text-sm text-muted-foreground">
        {unchanged.length} unchanged {unchanged.length === 1 ? 'section' : 'sections'}
      </summary>
      {unchanged.map(({ path, label, value }) => <div key={path}>
        <h5 className="font-medium">{label}</h5>
        <p className="whitespace-pre-wrap">{value}</p>
      </div>)}
    </details>}
  </div>;
}
