import { forwardRef } from 'react';
import { Link } from 'react-router-dom';

import { useChronicleIntent } from '@/features/patients/hooks/useChronicleIntent';

// Only a patient id may select a chart. Appointment, visit and triage row
// ids identify the work item and must never become a speculative target.
export const ChronicleIntentLink = forwardRef(function ChronicleIntentLink(
  { patientId, encounterId, admissionId, prefetchEnabled = true, ...props },
  ref,
) {
  const target = typeof patientId === 'string' && patientId ? patientId : null;
  const intent = useChronicleIntent(target, Boolean(target && prefetchEnabled), { patientAlias: true });
  const params = new URLSearchParams();
  if (encounterId) params.set('visit', encounterId);
  if (admissionId) params.set('admission', admissionId);
  const query = params.toString();
  const to = target ? `/patients/${encodeURIComponent(target)}${query ? `?${query}` : ''}` : '/patients';

  return <Link {...props} {...intent} ref={ref} to={to} />;
});
