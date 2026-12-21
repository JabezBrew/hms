// The active-visit feed also includes triage, consultation and on-hold visits.
// Only count the groups that the waiting room can display on this page.
export function waitingRoomGroups(visits) {
  const waiting = [];
  const called = [];
  const readyCheckout = [];
  for (const visit of visits ?? []) {
    if (visit.visit_status === 'waiting') waiting.push(visit);
    else if (visit.visit_status === 'called') called.push(visit);
    else if (visit.visit_status === 'ready_checkout') readyCheckout.push(visit);
  }
  return { waiting, called, readyCheckout, total: waiting.length + called.length + readyCheckout.length };
}
