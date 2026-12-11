export function formatNhisAmount(minor, currency) {
  if (!Number.isSafeInteger(minor) || !/^[A-Z]{3}$/.test(currency)) return 'Unavailable';
  const formatter = new Intl.NumberFormat('en-GH', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const absolute = Math.abs(minor);
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, '0');
  return formatter.formatToParts(minor < 0 ? -whole : whole)
    .map((part) => part.type === 'fraction' ? fraction : part.value).join('');
}

export function parseNhisAmount(value) {
  const match = /^(\d{1,14})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const minor = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}
