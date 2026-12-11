function comparable(value) {
  if (Array.isArray(value)) return value.map(comparable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, comparable(value[key])]));
  return value;
}

function sameValue(first, second) {
  return JSON.stringify(comparable(first)) === JSON.stringify(comparable(second));
}

export function fieldVisible(condition, values) {
  if (!condition) return true;
  const current = values[condition.field];
  if (!current) return false;
  const test = condition.test;
  switch (test.operator) {
    case 'equals': return sameValue(current, test.value);
    case 'not_equals': return !sameValue(current, test.value);
    case 'greater_than': return current.kind === 'number' && current.value > test.value;
    case 'less_than': return current.kind === 'number' && current.value < test.value;
    case 'in_list': return test.values.some(value => sameValue(current, value));
    case 'is_truthy': return current.kind === 'boolean' && current.value === true;
    default: return false;
  }
}

export function chartDraft(fields, raw) {
  const values = Object.create(null);
  const rows = [];
  for (const field of fields) {
    if (!fieldVisible(field.show_when, values)) continue;
    const { key, rule } = field;
    if (rule.kind === 'calculated') {
      if (rule.terms.every(term => values[term.field]?.kind === 'number')) {
        values[key] = { kind: 'number', value: rule.terms.reduce((sum, term) => sum + (term.subtract ? -1 : 1) * values[term.field].value, 0) };
      }
      continue;
    }
    rows.push(field);
    const input = Object.hasOwn(raw, key) ? raw[key] : undefined;
    if (input !== undefined && input !== '' && (!Array.isArray(input) || input.length)) {
      const value = inputValue(rule.kind, input);
      if (value) values[key] = value;
    }
  }
  const submitted = Object.fromEntries(rows.filter(row => values[row.key] !== undefined).map(row => [row.key, values[row.key]]));
  return { fields: rows, submitted };
}

function inputValue(kind, input) {
  if (kind === 'numeric' || kind === 'scale') return { kind: 'number', value: Number(input) };
  if (kind === 'boolean') return { kind, value: input === 'true' };
  if (kind === 'multi_select') return { kind: 'choices', value: input };
  if (kind === 'paired') {
    const components = Object.entries(input).filter(([, value]) => value !== '');
    return components.length ? { kind, value: Object.fromEntries(components.map(([key, value]) => [key, Number(value)])) } : null;
  }
  if (kind === 'body_map') return Object.values(input).some(Boolean) ? { kind, value: input } : null;
  return { kind: 'text', value: input };
}

export function formatChartValue(value, rule) {
  if (!value) return '';
  if (value.kind === 'number') return [value.value, rule.bounds?.unit].filter(item => item != null).join(' ');
  if (value.kind === 'boolean') return value.value ? 'Yes' : 'No';
  if (value.kind === 'paired') return rule.components.map(part => `${part.label} ${value.value[part.key]}${part.bounds.unit ? ` ${part.bounds.unit}` : ''}`).join(', ');
  if (value.kind === 'body_map') return [value.value.surface, value.value.side, value.value.region?.replaceAll('_', ' '), value.value.marker_label].filter(Boolean).join(', ');
  if (value.kind === 'choices') return value.value.map(choice => rule.options.find(option => option.value === choice)?.label || choice).join(', ');
  return String(rule.options?.find(option => option.value === value.value)?.label ?? value.value);
}

export function trendFields(fields) {
  return fields.flatMap(({ key, label, rule }) => {
    if (rule.kind === 'paired') return rule.components.map(part => ({ key, component: part.key, label: `${label} / ${part.label}` }));
    return ['numeric', 'scale', 'calculated'].includes(rule.kind) ? [{ key, label }] : [];
  });
}
