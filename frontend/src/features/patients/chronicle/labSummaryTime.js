// A release and a preliminary entry are different events. Never use an order
// or entry timestamp as the time of a verified result in a chart insert.
export function labSummaryTime(result) {
  if (result.status === 'verified' || result.status === 'corrected') {
    return result.reported_at || result.verified_at || null;
  }
  return result.entered_at || result.timestamp || null;
}
