const formatters = new Map();

export function formatInvoiceAmount(amount, currency = 'GHS') {
  if (amount == null || !Number.isFinite(Number(amount)) || !/^[A-Z]{3}$/.test(currency)) {
    return 'Unavailable';
  }
  if (!formatters.has(currency)) {
    formatters.set(currency, new Intl.NumberFormat('en-GH', {
      style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2,
    }));
  }
  return formatters.get(currency).format(amount);
}
