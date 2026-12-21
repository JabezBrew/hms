import { useState } from 'react';
import { useAuth } from '@/lib/auth';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { canManageAppointments } from '@/features/appointments/access';
import { AppointmentReschedulePanel } from '@/features/appointments/components/AppointmentReschedulePanel';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import {
  useAppointment,
  useUpdateAppointmentStatus,
  useCancelAppointment,
  useDeleteAppointment,
} from '@/features/appointments/hooks/useAppointmentQueries';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { AppointmentDetailContent } from './AppointmentDetailContent';
import { AppointmentDetailEmptyState } from './AppointmentDetailEmptyState';
import { AppointmentDetailErrorState } from './AppointmentDetailErrorState';
import { AppointmentDetailHeader } from './AppointmentDetailHeader';
import { AppointmentDetailLoadingState } from './AppointmentDetailLoadingState';
import {
  getAppointmentActionState,
  getAppointmentPatient,
  getAppointmentPractitioner,
  getAppointmentRange,
} from './appointmentDetailUtils';

const AppointmentDetail = ({ appointmentId, onBack, editOnOpen = false }) => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  const canManage = network?.isReadOnly === false && canManageAppointments(user);
  const [editing, setEditing] = useState(editOnOpen);
  const [cancellationReason, setCancellationReason] = useState('');

  const appointmentQuery = useAppointment(appointmentId);
  const {
    data: appointment,
    isLoading,
    isError,
    error,
  } = appointmentQuery;
  const updateStatusMutation = useUpdateAppointmentStatus();
  const cancelAppointmentMutation = useCancelAppointment();
  const deleteMutation = useDeleteAppointment();

  const handleBack = () => {
    if (onBack) {
      onBack();
      return;
    }

    navigate('/appointments');
  };

  const handleStatusUpdate = (newStatus) => {
    updateStatusMutation.mutate(
      { id: appointmentId, status: newStatus },
      {
        onSuccess: () => {
          toast.success(`Appointment status updated to ${newStatus}`);
        },
        onError: (mutationError) => {
          toast.error(mutationError?.message || 'Failed to update appointment status');
        },
      }
    );
  };

  const handleCancelAppointment = (event) => {
    const reason = cancellationReason.trim();
    if (!reason) {
      event?.preventDefault();
      toast.error('Enter a cancellation reason');
      return;
    }

    cancelAppointmentMutation.mutate(
      { id: appointmentId, reason },
      {
        onSuccess: () => {
          setCancellationReason('');
          toast.success('Appointment cancelled');
        },
        onError: (mutationError) => {
          event?.preventDefault();
          toast.error(mutationError?.message || 'Failed to cancel appointment');
        },
      }
    );
  };

  const handleDelete = () => {
    deleteMutation.mutate(appointmentId, {
      onSuccess: () => {
        toast.success('Appointment deleted successfully');
        handleBack();
      },
      onError: (mutationError) => {
        toast.error(mutationError?.message || 'Failed to delete appointment');
      },
    });
  };

  const handleEdit = () => {
    if (isRustV2ApiMode()) setEditing(true);
    else navigate(`/appointments/${appointmentId}/edit`);
  };

  const closeEditor = () => {
    if (editOnOpen) navigate(`/appointments/${appointmentId}`, { replace: true });
    else setEditing(false);
  };

  if (isLoading) {
    return <AppointmentDetailLoadingState />;
  }

  if (isError) {
    return (
      <AppointmentDetailErrorState
        message={error?.message}
        onBack={handleBack}
      />
    );
  }

  if (!appointment) {
    return <AppointmentDetailEmptyState onBack={handleBack} />;
  }

  const patient = getAppointmentPatient(appointment);
  const rust = isRustV2ApiMode();
  const patientId = rust ? appointment.patient_id : patient.id;
  const profile = rust && !canAccessPath(user, '/patients/:id/chronicle');
  const patientPath = patientId && (!profile || canAccessPath(user, '/patients/:id/profile'))
    ? `/patients/${encodeURIComponent(patientId)}${profile ? '/profile' : ''}`
    : null;
  const practitioner = getAppointmentPractitioner(appointment);
  const timeRange = getAppointmentRange(appointment);
  const showEditor = editing && canManage;
  const actionState = getAppointmentActionState(appointment, rust, {
    canManage: canManage && !cancelAppointmentMutation.isPending && !updateStatusMutation.isPending,
    editing: showEditor,
  });

  return (
    <div className="flex min-w-0">
      <div className="@container flex-1 min-w-0 space-y-3 p-3 sm:p-4 lg:p-5 animate-chronicle-enter [overflow-wrap:anywhere]">
        <AppointmentDetailHeader
          actionState={actionState}
          appointment={appointment}
          cancellationReason={cancellationReason}
          cancelAppointmentMutation={cancelAppointmentMutation}
          deleteMutation={deleteMutation}
          onBack={handleBack}
          onNavigate={navigate}
          onCancelAppointment={handleCancelAppointment}
          onDelete={handleDelete}
          onEdit={handleEdit}
          onStatusUpdate={handleStatusUpdate}
          patient={patient}
          patientPath={patientPath}
          practitioner={practitioner}
          setCancellationReason={setCancellationReason}
          timeRange={timeRange}
          updateStatusMutation={updateStatusMutation}
        />

        <AppointmentDetailContent appointment={appointment} rustV2Mode={actionState.rustV2Mode} />
        {isRustV2ApiMode() && appointment.series_id && <Link to={`/appointments/series/${appointment.series_id}`} className="inline-flex rounded-md border px-4 py-2 text-sm font-medium hover:bg-muted">Review appointment group</Link>}
      </div>
      {showEditor && (
        <AppointmentReschedulePanel id={appointmentId} onClose={closeEditor} appointmentQuery={appointmentQuery} />
      )}
    </div>
  );
};

export default AppointmentDetail;
