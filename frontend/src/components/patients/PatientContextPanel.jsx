import X from 'lucide-react/dist/esm/icons/x.js';
import User from 'lucide-react/dist/esm/icons/user.js';
import Calendar from 'lucide-react/dist/esm/icons/calendar.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { usePatient } from "@/features/patients/hooks/usePatientQueries";
import { useAppointments } from "@/features/appointments/hooks/useAppointmentQueries";

import format from "date-fns/format";

const formatDate = (value) => {
  if (!value) return "-";
  try {
    return format(new Date(value), "MMM d, yyyy");
  } catch {
    return "-";
  }
};

const formatDateTime = (value) => {
  if (!value) return "-";
  try {
    return format(new Date(value), "MMM d, yyyy h:mm a");
  } catch {
    return "-";
  }
};

function PatientContextHeader({ headerName, headerMrn, onClose }) {
  return (
    <DialogHeader className="flex items-center justify-between px-6 py-4 border-b border-border bg-card">
      <div className="flex items-center gap-3">
        <div className="p-2 rounded-lg bg-primary/10 text-primary">
          <User className="size-5" />
        </div>
        <div>
          <DialogTitle className="font-display text-xl text-foreground">
            Patient Context
          </DialogTitle>
          <DialogDescription className="font-mono text-xs text-muted-foreground">
            {headerName}
            {headerMrn ? ` · ${headerMrn}` : ""}
          </DialogDescription>
        </div>
      </div>
      <Button variant="ghost" size="sm" onClick={onClose} className="font-mono text-xs">
        <X className="size-4" />
      </Button>
    </DialogHeader>
  );
}

function DemographicsSection({ demographics, headerName, headerMrn }) {
  return (
    <section className="rounded-xl border border-border/70 bg-card/70 p-4">
      <p className="font-mono text-xs uppercase tracking-[0.2em] text-muted-foreground">
        Demographics
      </p>
      <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
        <div>
          <p className="text-muted-foreground text-xs">MRN</p>
          <p className="text-foreground font-mono">{headerMrn || "-"}</p>
        </div>
        <div>
          <p className="text-muted-foreground text-xs">Name</p>
          <p className="text-foreground">{headerName}</p>
        </div>
        {demographics?.dob !== undefined && (
          <div>
            <p className="text-muted-foreground text-xs">DOB</p>
            <p className="text-foreground">{formatDate(demographics.dob)}</p>
          </div>
        )}
        {demographics?.gender !== undefined && (
          <div>
            <p className="text-muted-foreground text-xs">Gender</p>
            <p className="text-foreground">{demographics.gender || "-"}</p>
          </div>
        )}
        {demographics?.ward && (
          <div className="col-span-2">
            <Badge variant="outline" className="font-mono text-[10px]">
              {demographics.ward}
            </Badge>
          </div>
        )}
      </div>
    </section>
  );
}

function AppointmentSummarySection({ title, icon: Icon, loading, emptyMessage, appointments }) {
  return (
    <section className="rounded-xl border border-border/70 bg-card/70 p-4 space-y-3">
      <div className="flex items-center gap-2">
        <Icon className="size-4 text-primary" />
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-muted-foreground">
          {title}
        </p>
      </div>
      {loading ? (
        <Skeleton className="h-20 w-full" />
      ) : appointments.length === 0 ? (
        <p className="text-xs text-muted-foreground">{emptyMessage}</p>
      ) : (
        <div className="space-y-2 text-sm">
          {appointments.map((appointment) => (
            <div key={appointment.id} className="flex items-center justify-between">
              <span className="text-foreground">
                {appointment.appointmentType?.coding?.[0]?.display || "Appointment"}
              </span>
              <span className="text-muted-foreground text-xs">
                {formatDateTime(appointment.start)}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function ReceptionContextSections({ appointmentSummary, appointmentsLoading }) {
  return (
    <>
      <AppointmentSummarySection
        title="Upcoming / Active"
        icon={Calendar}
        loading={appointmentsLoading}
        emptyMessage="No upcoming appointments"
        appointments={appointmentSummary.upcoming}
      />

      <AppointmentSummarySection
        title="Appointment History"
        icon={FileText}
        loading={appointmentsLoading}
        emptyMessage="No appointment history"
        appointments={appointmentSummary.history}
      />
    </>
  );
}

export default function PatientContextPanel({
  open,
  onClose,
  mode,
  patientId,
  fhirPatientId,
  patientName,
  patientMrn,
  patientContext,
}) {
  const showReception = mode === "reception";

  const { data: patientDetails } = usePatient(patientId, { enabled: open && !!patientId });
  const { data: appointmentsData, isLoading: appointmentsLoading } = useAppointments(
    fhirPatientId ? { patient_id: fhirPatientId } : {},
    { enabled: open && showReception && !!fhirPatientId }
  );

  const demographics = useMemo(() => {
    if (showReception && patientContext) {
      return {
        name: patientContext.name || patientName,
        mrn: patientContext.mrn || patientMrn,
        dob: patientContext.dob,
        gender: patientContext.gender_display || patientContext.gender,
      };
    }

    const local = patientDetails?.local_data || patientDetails;
    return {
      name: local?.user_details
        ? `${local.user_details.first_name || ""} ${local.user_details.last_name || ""}`.trim()
        : patientName,
      mrn: local?.medical_record_number || patientMrn,
      dob: local?.user_details?.date_of_birth || local?.date_of_birth,
      gender: local?.user_details?.gender || local?.gender,
    };
  }, [patientDetails, patientContext, patientName, patientMrn, showReception]);

  const appointments = useMemo(() => {
    if (!appointmentsData) return [];
    if (appointmentsData.entry) {
      return appointmentsData.entry.reduce((appointmentsList, entry) => {
        if (entry.resource?.resourceType === "Appointment") {
          appointmentsList.push(entry.resource);
        }
        return appointmentsList;
      }, []);
    }
    if (Array.isArray(appointmentsData)) return appointmentsData;
    if (appointmentsData.results) return appointmentsData.results;
    return [];
  }, [appointmentsData]);

  const appointmentSummary = useMemo(() => {
    const now = new Date();
    const upcomingStatuses = ["proposed", "pending", "booked", "arrived"];
    const historyStatuses = ["fulfilled", "cancelled", "noshow"];

    const upcoming = appointments
      .filter((appt) => upcomingStatuses.includes(appt.status))
      .sort((a, b) => new Date(a.start || 0) - new Date(b.start || 0))
      .slice(0, 3);

    const history = appointments
      .filter((appt) => historyStatuses.includes(appt.status) || new Date(appt.start || 0) < now)
      .sort((a, b) => new Date(b.start || 0) - new Date(a.start || 0))
      .slice(0, 3);

    return { upcoming, history };
  }, [appointments]);

  const headerName = demographics?.name || patientName || "Patient";
  const headerMrn = demographics?.mrn || patientMrn;

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => {
      if (!nextOpen) onClose();
    }}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto p-0">
        <PatientContextHeader headerName={headerName} headerMrn={headerMrn} onClose={onClose} />
        <div className="p-6 space-y-6">
        <DemographicsSection demographics={demographics} headerName={headerName} headerMrn={headerMrn} />

        {showReception && (
          <ReceptionContextSections
            appointmentSummary={appointmentSummary}
            appointmentsLoading={appointmentsLoading}
          />
        )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
