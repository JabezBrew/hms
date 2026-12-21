import { Button } from '@/components/ui/button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
/* oxlint-disable react-doctor/prefer-useReducer -- Booking state is owned by useAppointmentCreateController; a reducer would not improve the render shell. */
import { Form } from '@/components/ui/form';
import { PageShell } from '@/shared/components/page/PageShell';
import { usePageMeta } from '@/shared/hooks/usePageMeta';

import { AppointmentCreateHeader } from './appointment-create/AppointmentCreateHeader';
import { AppointmentCreateLoadingState } from './appointment-create/AppointmentCreateLoadingState';
import { AppointmentCreateActions } from './appointment-create/AppointmentCreateActions';
import { AppointmentCreateSidebar } from './appointment-create/AppointmentCreateSidebar';
import { AppointmentCreateTimePanel } from './appointment-create/AppointmentCreateTimePanel';
import { useAppointmentCreateController } from './appointment-create/useAppointmentCreateController';
import { SeriesBookingEntry } from '../series/SeriesBookingEntry';

const AppointmentCreatePage = () => {
  const controller = useAppointmentCreateController();
  const pageMeta = usePageMeta({
    title: 'Schedule Appointment | Hospital Management System',
    breadcrumbs: [
      { label: 'Schedule', path: '/appointments' },
      { label: 'Schedule Appointment' },
    ],
  });

  if (controller.loading) {
    return <AppointmentCreateLoadingState pageMeta={pageMeta} />;
  }

  return (
    <PageShell className="@container/booking">
      {pageMeta}

      <AppointmentCreateHeader
        isWaitlistPromotion={controller.isWaitlistPromotion}
        onBack={controller.navigateToAppointments}
        progress={controller.progress}
      />

      {controller.serviceMessage && <Alert><AlertTitle>Service selection</AlertTitle><AlertDescription><div className="flex flex-wrap items-center gap-3"><p>{controller.serviceMessage}</p><Button type="button" variant="outline" disabled={!controller.canRefreshServices} onClick={() => { void controller.refreshServiceChoices(); }}>Refresh service choices</Button></div></AlertDescription></Alert>}
      <Form {...controller.form}>
        <form onSubmit={controller.form.handleSubmit(controller.onSubmit)}>
          <div className="grid grid-cols-1 @[52rem]/booking:grid-cols-[20rem_minmax(0,1fr)]">
            <AppointmentCreateSidebar
              appointmentTypes={controller.appointmentTypes}
              clearSelectedTime={controller.clearSelectedTime}
              clinicState={{
                isPoolClinic: controller.isPoolClinic,
                selectedClinic: controller.selectedClinic,
                watchClinicId: controller.watchClinicId,
              }}
              clinics={controller.clinics}
              form={controller.form}
              handleClinicChange={controller.handleClinicChange}
              handlePractitionerChange={controller.handlePractitionerChange}
              patientOptions={controller.patientOptions}
              practitionerOptions={controller.practitionerOptions}
              selectedSlotRequiresOverbook={controller.selectedSlotRequiresOverbook}
              setPatientSearchQuery={controller.setPatientSearchQuery}
              setPractitionerSearchQuery={controller.setPractitionerSearchQuery}
              searchState={{
                isLoadingPatients: controller.isLoadingPatients,
                isLoadingPractitioners: controller.isLoadingPractitioners,
              }}
              submissionState={{ submitting: controller.submitting }}
            />

            <AppointmentCreateTimePanel
              serviceAvailable={!isRustV2ApiMode() || controller.serviceAvailable}
              seriesEntry={controller.selectedPatientName && (
                <SeriesBookingEntry
                  serviceAvailable={controller.serviceAvailable}
                  disabled={controller.isWaitlistPromotion || controller.submitting}
                  context={{
                    patientId: controller.watchPatientId,
                    clinicId: controller.watchClinicId,
                    serviceId: controller.watchAppointmentTypeId,
                    practitionerId: controller.requiresPractitioner ? controller.watchPractitionerId : undefined,
                    practitionerName: controller.selectedPractitionerName,
                    patientName: controller.selectedPatientName,
                    clinicName: controller.selectedClinic?.name,
                    serviceName: controller.selectedTypeName,
                  }}
                />
              )}
              clearSelectedTime={controller.clearSelectedTime}
              form={controller.form}
              handleSlotSelect={controller.handleSlotSelect}
              isPoolClinic={controller.isPoolClinic}
              requiresPractitioner={controller.requiresPractitioner}
              selectedClinicName={controller.selectedClinic?.name}
              selectedPatientName={controller.selectedPatientName}
              selectedPractitionerName={controller.selectedPractitionerName}
              selectedTypeName={controller.selectedTypeName}
              watchAppointmentTypeId={controller.watchAppointmentTypeId}
              watchClinicId={controller.watchClinicId}
              watchPractitionerId={controller.watchPractitionerId}
            />
            <AppointmentCreateActions
              formReady={controller.formReady && Boolean(controller.selectedPatientName)}
              patientName={controller.selectedPatientName}
              selectedSlot={controller.selectedSlot}
              isWaitlistPromotion={controller.isWaitlistPromotion}
              onCancel={controller.navigateToAppointments}
              submitting={controller.submitting}
            />
          </div>
        </form>
      </Form>
    </PageShell>
  );
};

export default AppointmentCreatePage;
