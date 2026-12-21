import X from 'lucide-react/dist/esm/icons/x.js';
import Send from 'lucide-react/dist/esm/icons/send.js';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import AlertCircle from 'lucide-react/dist/esm/icons/circle-alert.js';
import { useState } from "react";
import { cn } from "@/lib/utils";
import { SlideOver } from '@/components/ui/SlideOver';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { useCreateReferral, useSubmitReferral } from "@/features/referrals/hooks";
import { toast } from "sonner";
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { useAuth } from '@/lib/auth';
import { ReferralRecipientField } from '@/features/referrals/components/ReferralRecipientField';

/**
 * ReferralForm - Referral creation wizard
 *
 * Features:
 * - Department and specialty selection
 * - Urgency levels (routine, urgent, emergency)
 * - Clinical summary and reason
 * - Referring provider info
 * - Immediate submission workflow
 * - Chronicle design system styling
 */
function createReferralFormDraft() {
  return {
    department: "",
    specialty: "",
    urgency: "routine",
    reason: "",
  };
}

const DEPARTMENTS = [
  { value: "cardiology", label: "Cardiology" },
  { value: "dermatology", label: "Dermatology" },
  { value: "endocrinology", label: "Endocrinology" },
  { value: "gastroenterology", label: "Gastroenterology" },
  { value: "general_surgery", label: "General Surgery" },
  { value: "neurology", label: "Neurology" },
  { value: "obstetrics_gynecology", label: "Obstetrics & Gynecology" },
  { value: "oncology", label: "Oncology" },
  { value: "ophthalmology", label: "Ophthalmology" },
  { value: "orthopedics", label: "Orthopedics" },
  { value: "otolaryngology", label: "Otolaryngology (ENT)" },
  { value: "pediatrics", label: "Pediatrics" },
  { value: "psychiatry", label: "Psychiatry" },
  { value: "pulmonology", label: "Pulmonology" },
  { value: "radiology", label: "Radiology" },
  { value: "rheumatology", label: "Rheumatology" },
  { value: "urology", label: "Urology" },
];

const URGENCY_CONFIG = {
  routine: {
    label: "Routine",
    color: "text-sm font-medium",
    description: "Standard appointment within 2-4 weeks",
  },
  urgent: {
    label: "Urgent",
    color: "badge-chronicle-amber",
    description: "Needs to be seen within 1 week",
  },
  emergency: {
    label: "Emergency",
    color: "badge-chronicle-rose",
    description: "Requires immediate attention within 24-48 hours",
  },
};

function ReferralFormHeader({ patientName, onClose, isSubmitting }) {
  return (
    <header className="flex items-center justify-between gap-2 px-4 py-3 sm:px-6 border-b border-border bg-card">
      <div className="flex min-w-0 items-center gap-3 [overflow-wrap:anywhere]">
        <div className="p-2 rounded-lg bg-secondary">
          <Send className="size-5 text-primary" aria-hidden="true" />
        </div>
        <div>
          <h2 id="referral-form-title" className="font-display text-xl text-foreground">
            Request Consult
          </h2>
          <p className="font-mono text-xs text-muted-foreground mt-0.5">
            {patientName}
          </p>
        </div>
      </div>

      <Button
        variant="ghost"
        size="sm"
        disabled={isSubmitting}
        onClick={onClose}
      >
        <X className="size-4 mr-1.5" aria-hidden="true" />
        Close
      </Button>
    </header>
  );
}

function EmergencyReferralAlert() {
  return (
    <Alert variant="destructive">
      <AlertTriangle className="size-4" aria-hidden="true" />
      <AlertDescription>
        Emergency referrals require immediate attention. Please ensure all
        critical information is included and consider direct communication
        with the specialist.
      </AlertDescription>
    </Alert>
  );
}

function ReferralDestinationSection({ formData, errors, onChange }) {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="department">
          Department *
        </Label>
        <Select
          value={formData.department}
          onValueChange={(value) => onChange("department", value)}
        >
          <SelectTrigger
            id="department"
            aria-invalid={Boolean(errors.department)}
            aria-describedby={errors.department ? "department-error" : undefined}
          >
            <SelectValue placeholder="Select department..." />
          </SelectTrigger>
          <SelectContent>
            {DEPARTMENTS.map((dept) => (
              <SelectItem key={dept.value} value={dept.value}>
                {dept.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {errors.department && (
          <p id="department-error" className="text-sm text-destructive">{errors.department}</p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="specialty">Specific Specialty (Optional)</Label>
        <Input
          id="specialty"
          placeholder="e.g., Interventional Cardiology, Pediatric Neurology"
          value={formData.specialty}
          onChange={(event) => onChange("specialty", event.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          If different from department
        </p>
      </div>
    </div>
  );
}

function ReferralUrgencySection({ formData, errors, onChange }) {
  return (
    <fieldset className="min-w-0 space-y-3">
      <legend className="text-sm font-medium">
        Urgency Level *
      </legend>
      <div className="space-y-2">
        {Object.entries(URGENCY_CONFIG).map(([key, config]) => (
          <label
            key={key}
            className={cn(
              "block border rounded-lg p-3 cursor-pointer transition-colors focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2",
              formData.urgency === key
                ? "border-primary bg-secondary"
                : "border-input hover:border-primary"
            )}
          >
            <div className="flex items-start justify-between">
              <div className="flex items-start gap-3">
                <input
                  type="radio"
                  name="referral-urgency"
                  value={key}
                  aria-label={config.label}
                  checked={formData.urgency === key}
                  onChange={() => onChange("urgency", key)}
                  className="mt-1 size-6 shrink-0 accent-primary"
                />
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <span className={config.color}>{config.label}</span>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {config.description}
                  </p>
                </div>
              </div>
            </div>
          </label>
        ))}
      </div>
      {errors.urgency && (
        <p className="text-sm text-destructive">{errors.urgency}</p>
      )}
    </fieldset>
  );
}

function ReferralReasonSection({ formData, errors, onChange }) {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="reason">
          Reason for Referral *
        </Label>
        <Textarea
          id="reason"
          aria-invalid={Boolean(errors.reason)}
          aria-describedby={errors.reason ? "reason-error" : undefined}
          placeholder="Brief statement of why the patient needs specialist consultation (e.g., 'Evaluation of persistent chest pain', 'Management of uncontrolled diabetes')"
          value={formData.reason}
          onChange={(event) => onChange("reason", event.target.value)}
          className={cn(
            "min-h-[100px]",
            errors.reason && "border-destructive"
          )}
        />
        {errors.reason && (
          <p id="reason-error" className="text-sm text-destructive">{errors.reason}</p>
        )}
        <p className="text-xs text-muted-foreground">
          The consulted specialist will have access to the patient's full chronicle.
        </p>
      </div>
    </div>
  );
}

function ReferralNotice({ department }) {
  return (
    <Alert>
      <AlertCircle className="size-4" />
      <AlertDescription>
        This referral will be sent to the {department || "selected"}{" "}
        department for review. You will be notified when the specialist
        responds.
      </AlertDescription>
    </Alert>
  );
}

function ReferralFormFooter({ isSubmitting, onCancel, onSubmit }) {
  return (
    <footer className="flex-wrap gap-2 border-t border-border bg-card px-6 py-4 flex items-center justify-between">
      <Button variant="ghost" disabled={isSubmitting} onClick={onCancel} className="font-mono text-xs">
        Cancel
      </Button>
      <Button
        onClick={onSubmit}
        disabled={isSubmitting}
      >
        {isSubmitting ? (
          "Submitting..."
        ) : (
          <>
            <Send className="size-4 mr-2" />
            Submit Referral
          </>
        )}
      </Button>
    </footer>
  );
}

const ReferralForm = ({ open, onClose, patient, encounter, onReferralCreated }) => {
  // Get patient and encounter IDs
  const patientId = patient?.local_data?.id || patient?.id;
  const encounterId = encounter?.local_data?.id || encounter?.id;
  const contentKey = `${patientId || "no-patient"}:${encounterId || "no-encounter"}`;

  return open ? (
    <ReferralFormContent
      key={contentKey}
      onClose={onClose}
      patient={patient}
      encounter={encounter}
      patientId={patientId}
      encounterId={encounterId}
      onReferralCreated={onReferralCreated}
    />
  ) : null;
};

function ReferralFormContent({
  onClose,
  patient,
  encounter,
  patientId,
  encounterId,
  onReferralCreated,
}) {
  const rust = isRustV2ApiMode();
  const { user } = useAuth();
  const scope = useAuthScope(user);
  // Form state
  const [formData, setFormData] = useState(createReferralFormDraft);

  const [errors, setErrors] = useState({});

  // API mutations
  const createReferral = useCreateReferral();
  const submitReferral = useSubmitReferral();

  const updateField = (field, value) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
  };

  // Validation
  const validate = () => {
    const newErrors = {};

    if (rust ? !formData.destination || formData.destination.scope !== scope : !formData.department) {
      newErrors.department = "Department is required";
      if (rust) newErrors.department = 'Select a current recipient.';
    }
    if (!formData.urgency) {
      newErrors.urgency = "Urgency level is required";
    }
    if (!formData.reason || formData.reason.trim() === "") {
      newErrors.reason = "Reason for referral is required";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  // Determine if this is an inpatient referral based on encounter type
  const isInpatientReferral = () => {
    const encounterType = encounter?.local_data?.encounter_type || encounter?.encounter_type;
    // Check if encounter is inpatient (admission, inpatient, etc.)
    if (encounterType) {
      const inpatientTypes = ['inpatient', 'admission', 'emergency', 'hospitalization'];
      return inpatientTypes.includes(encounterType.toLowerCase());
    }
    return false;
  };

  // Handle submit
  const handleSubmit = async () => {
    if (!validate()) return;

    try {
      // Determine referral type based on encounter
      const referralType = isInpatientReferral() ? 'inpatient' : 'opd';

      // Create referral
      const referralData = rust ? {
        patient: patientId,
        destination: { kind: formData.destination.kind, id: formData.destination.id },
        urgency: formData.urgency,
        reason: formData.reason,
      } : {
        patient: patientId,
        encounter: encounterId || null,
        referred_to_department: formData.department,
        referred_to_specialty: formData.specialty || formData.department,
        urgency: formData.urgency,
        reason: formData.reason,
        referral_type: referralType,
      };

      const createdReferral = await createReferral.mutateAsync(referralData);

      // Submit referral immediately
      if (!rust) await submitReferral.mutateAsync(createdReferral.id);

      toast.success("Referral submitted", {
        description: `Referral #${createdReferral.referral_number} has been sent to ${rust ? formData.destination.label : formData.department}`,
      });

      if (onReferralCreated) {
        onReferralCreated(createdReferral);
      }

      onClose();
    } catch (error) {
      toast.error("Failed to create referral", {
        description: error.message || "Please try again",
      });
    }
  };

  // Get patient display name
  const patientName = patient?.local_data?.user_details
    ? `${patient.local_data.user_details.first_name || ''} ${patient.local_data.user_details.last_name || ''}`.trim()
    : patient?.local_data?.first_name
    ? `${patient.local_data.first_name} ${patient.local_data.last_name || ''}`.trim()
    : patient?.name || 'Patient';

  const isSubmitting = createReferral.isPending || submitReferral.isPending;
  return (
    <SlideOver
      data-chronicle-split=""
      open
      title="Request Consult"
      onClose={() => { if (!isSubmitting) onClose(); }}
      header={<ReferralFormHeader patientName={patientName} onClose={onClose} isSubmitting={isSubmitting} />}
      bodyClassName="contents"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="space-y-6">
          {formData.urgency === "emergency" && (
            <EmergencyReferralAlert />
          )}

          {rust ? <ReferralRecipientField value={formData.destination} error={errors.department} onChange={recipient => updateField('destination', recipient)} /> : <ReferralDestinationSection
            formData={formData}
            errors={errors}
            onChange={updateField}
          />}

          <ReferralUrgencySection
            formData={formData}
            errors={errors}
            onChange={updateField}
          />

          <ReferralReasonSection
            formData={formData}
            errors={errors}
            onChange={updateField}
          />

          <ReferralNotice department={rust ? formData.destination?.label : formData.department} />
        </div>
      </div>

      <ReferralFormFooter
        isSubmitting={isSubmitting}
        onCancel={onClose}
        onSubmit={handleSubmit}
      />
    </SlideOver>
  );
}

export default ReferralForm;
