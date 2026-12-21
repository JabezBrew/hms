import { lazy, Suspense } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageState } from '@/shared/components/page/PageState';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { useAppointment } from '../hooks/useAppointmentQueries';
import { AppointmentDetailErrorState } from '@/components/appointments/AppointmentDetailErrorState';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import AppointmentDetailPage from './AppointmentDetailPage';

const AppointmentForm = lazy(() => import('../components/AppointmentForm'));

function legacyFormValues(data) {
  const participantId = type => data.participant?.find(person =>
    person.actor?.reference?.startsWith(type + '/'))?.actor.reference.split('/')[1] || '';
  return {
    patientId: participantId('Patient'),
    practitionerId: participantId('Practitioner'),
    appointmentTypeId: '',
    date: data.start,
    description: data.description || '',
    comment: data.comment || '',
  };
}

function LegacyEditPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, isPending, isError } = useAppointment(id);
  const pageMeta = usePageMeta({
    title: 'Edit Appointment | Hospital Management System',
    breadcrumbs: [
      { label: 'Schedule', path: '/appointments' },
      { label: 'Edit Appointment', path: `/appointments/${id}/edit` },
    ],
  });
  const loading = <PageState variant="loading" title="Loading appointment" />;
  return (
    <PageShell>
      {pageMeta}
      <PageHeader title="Edit Appointment" />
      <Suspense fallback={loading}>
        {isPending ? loading : isError || !data ? (
          <AppointmentDetailErrorState onBack={() => navigate('/appointments')} />
        ) : (
          <AppointmentForm
            key={id}
            initialData={legacyFormValues(data)}
            onSuccess={updated => navigate(`/appointments/${updated.id}`)}
            isEditing
          />
        )}
      </Suspense>
    </PageShell>
  );
}

export default function AppointmentEditPage() {
  return isRustV2ApiMode() ? <AppointmentDetailPage editOnOpen /> : <LegacyEditPage />;
}
