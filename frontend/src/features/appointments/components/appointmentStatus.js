export function isScheduled(appointment) {
  return appointment?.v2_status != null
    ? appointment.v2_status === 'scheduled'
    : appointment?.status === 'booked';
}
