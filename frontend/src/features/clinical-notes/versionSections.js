import { bodyFields } from './model';

// Use the same bounded paths as the editor. If parsing would lose precision,
// duplicate keys or empty containers, keep the exact original text instead.
export function versionSections(body) {
  if (!/^\s*[[{]/.test(body)) return null;
  try {
    const parsed = JSON.parse(body);
    const compact = body.replace(/"(?:[^"\\]|\\.)*"|\s+/g, match => match.startsWith('"') ? match : '');
    const serialized = JSON.stringify(parsed, (_, value) => {
      if (value && typeof value === 'object' && !Object.keys(value).length) throw new Error('Empty section');
      return value;
    });
    if (serialized !== compact) return null;

    const fields = new Map();
    for (const field of bodyFields(body)) {
      const path = [];
      let value = parsed;
      for (const key of field.path) {
        path.push(Array.isArray(value) ? Number(key) : key);
        value = value[key];
      }
      fields.set(JSON.stringify(path), { label: field.label, value });
    }
    return { fields, parsed };
  } catch {
    return null;
  }
}
