import X from 'lucide-react/dist/esm/icons/x.js';
import Send from 'lucide-react/dist/esm/icons/send.js';
import AlertCircle from 'lucide-react/dist/esm/icons/circle-alert.js';
import Building2 from 'lucide-react/dist/esm/icons/building-2.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import { useState } from "react";
import { cn } from "@/lib/utils";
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
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";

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
    color: "bg-muted text-muted-foreground",
    description: "Standard appointment within 2-4 weeks",
  },
  urgent: {
    label: "Urgent",
    color: "bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400",
    description: "Needs to be seen within 1 week",
  },
  emergency: {
    label: "Emergency",
    color: "bg-rose-100 dark:bg-rose-900/30 text-rose-700 dark:text-rose-400",
    description: "Requires immediate attention within 24-48 hours",
  },
};

function ReferralFormHeader({ patientName, onClose }) {
  return (
    <header className="flex items-center justify-between px-6 py-4 border-b border-border bg-card">
      <div className="flex items-center gap-3">
        <div className="p-2 rounded-lg bg-emerald-100 dark:bg-emerald-900/30">
          <Send className="size-5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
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
        variant="destructive"
        size="sm"
        onClick={onClose}
        className="font-mono text-xs bg-red-500 hover:bg-red-600 text-white"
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
      <AlertCircle className="size-4" />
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
    <Card className="border-border">
      <CardContent className="pt-6 space-y-4">
        <div className="space-y-2">
          <Label htmlFor="department">
            Department *
            <Building2 className="inline size-3 ml-1 text-muted-foreground" />
          </Label>
          <Select
            value={formData.department}
            onValueChange={(value) => onChange("department", value)}
          >
            <SelectTrigger
              className={cn(errors.department && "border-rose-500")}
            >
              <SelectValue placeholder="Select department..." />
            </SelectTrigger>
            <SelectContent className="z-[200]">
              {DEPARTMENTS.map((dept) => (
                <SelectItem key={dept.value} value={dept.value}>
                  {dept.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {errors.department && (
            <p className="text-sm text-rose-600">{errors.department}</p>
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
      </CardContent>
    </Card>
  );
}

function ReferralUrgencySection({ formData, errors, onChange }) {
  return (
    <Card className="border-border">
      <CardContent className="pt-6 space-y-3">
        <Label>
          Urgency Level *
          <Clock className="inline size-3 ml-1 text-muted-foreground" />
        </Label>
        <div className="space-y-2">
          {Object.entries(URGENCY_CONFIG).map(([key, config]) => (
            <label
              key={key}
              className={cn(
                "border-2 rounded-lg p-4 cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                formData.urgency === key
                  ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-900/20"
                  : "border-border hover:border-muted-foreground/50"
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
                    className="mt-1"
                  />
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <Badge className={config.color}>{config.label}</Badge>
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
          <p className="text-sm text-rose-600">{errors.urgency}</p>
        )}
      </CardContent>
    </Card>
  );
}

function ReferralReasonSection({ formData, errors, onChange }) {
  return (
    <Card className="border-border">
      <CardContent className="pt-6 space-y-4">
        <div className="space-y-2">
          <Label htmlFor="reason">
            Reason for Referral *
            <FileText className="inline size-3 ml-1 text-muted-foreground" />
          </Label>
          <Textarea
            id="reason"
            placeholder="Brief statement of why the patient needs specialist consultation (e.g., 'Evaluation of persistent chest pain', 'Management of uncontrolled diabetes')"
            value={formData.reason}
            onChange={(event) => onChange("reason", event.target.value)}
            className={cn(
              "min-h-[100px]",
              errors.reason && "border-rose-500"
            )}
          />
          {errors.reason && (
            <p className="text-sm text-rose-600">{errors.reason}</p>
          )}
          <p className="text-xs text-muted-foreground">
            The consulted specialist will have access to the patient's full chronicle.
          </p>
        </div>
      </CardContent>
    </Card>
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
    <footer className="border-t border-border bg-card px-6 py-4 flex items-center justify-between">
      <Button variant="ghost" onClick={onCancel} className="font-mono text-xs">
        Cancel
      </Button>
      <Button
        onClick={onSubmit}
        disabled={isSubmitting}
        className="bg-emerald-600 hover:bg-emerald-700 font-mono text-xs"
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

  return (
    <dialog
      open={open}
      aria-labelledby="referral-form-title"
      className={cn(
        "fixed inset-y-0 left-auto right-0 z-[100] m-0 h-auto max-h-none w-full max-w-none p-0 lg:w-1/2 bg-background border-0 border-l border-border",
        "transform transition-transform duration-300 ease-in-out",
        "flex flex-col shadow-2xl",
        open ? "translate-x-0" : "translate-x-full"
      )}
    >
      {open ? (
        <ReferralFormContent
          key={contentKey}
          onClose={onClose}
          patient={patient}
          encounter={encounter}
          patientId={patientId}
          encounterId={encounterId}
          onReferralCreated={onReferralCreated}
        />
      ) : null}
    </dialog>
  );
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

  return (
    <>
      <ReferralFormHeader patientName={patientName} onClose={onClose} />

      <div className="flex-1 overflow-y-auto p-6">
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
        isSubmitting={createReferral.isPending || submitReferral.isPending}
        onCancel={onClose}
        onSubmit={handleSubmit}
      />
    </>
  );
}

export default ReferralForm;
