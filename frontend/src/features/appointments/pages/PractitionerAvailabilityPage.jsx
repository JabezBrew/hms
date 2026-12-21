import PractitionerAvailabilityPage from './practitioner-availability/PractitionerAvailabilityPage';
import { ScheduleNavigation } from './appointments/ScheduleNavigation';

export default function AvailabilityRoute() {
  return (
    <>
      <ScheduleNavigation activeHref="/practitioner-availability" />
      <PractitionerAvailabilityPage />
    </>
  );
}
