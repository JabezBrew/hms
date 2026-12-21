import { LabPatientContext, SelectedOrderDetail } from '@/features/laboratory/components/LabPatientContext';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import Droplet from 'lucide-react/dist/esm/icons/droplet.js';
import AlertCircle from 'lucide-react/dist/esm/icons/circle-alert.js';
import { useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import format from "date-fns/format";
import { toast } from "sonner";
import { useCreateLabSpecimen, useCollectLabOrder } from "@/features/laboratory/hooks";

const SPECIMEN_TYPES = [
  { value: "blood", label: "Blood" },
  { value: "serum", label: "Serum" },
  { value: "plasma", label: "Plasma" },
  { value: "urine", label: "Urine" },
  { value: "stool", label: "Stool" },
  { value: "sputum", label: "Sputum" },
  { value: "csf", label: "Cerebrospinal Fluid (CSF)" },
  { value: "swab", label: "Swab" },
  { value: "tissue", label: "Tissue" },
  { value: "other", label: "Other" },
];

const CONTAINER_TYPES = [
  { value: "red_top", label: "Red Top (No Additive)" },
  { value: "lavender_top", label: "Lavender Top (EDTA)" },
  { value: "green_top", label: "Green Top (Heparin)" },
  { value: "blue_top", label: "Blue Top (Citrate)" },
  { value: "yellow_top", label: "Yellow Top (ACD)" },
  { value: "gray_top", label: "Gray Top (Oxalate/Fluoride)" },
  { value: "gold_top", label: "Gold/SST (Gel Separator)" },
  { value: "urine_cup", label: "Urine Cup" },
  { value: "sterile_container", label: "Sterile Container" },
  { value: "swab_transport", label: "Swab Transport" },
  { value: "other", label: "Other" },
];

function SpecimenCollectionHeader({ orderNumber }) {
  return (
    <DialogHeader>
      <div className="flex items-center gap-3 pr-6 text-left">
        <div className="p-2 rounded-lg bg-amber-100 dark:bg-amber-900/30">
          <Droplet className="size-5 text-amber-600 dark:text-amber-400" />
        </div>
        <div className="min-w-0">
          <DialogTitle className="font-display text-xl">
            Collect Specimen
          </DialogTitle>
          <DialogDescription className="font-mono text-xs [overflow-wrap:anywhere]">
            Order {orderNumber}
          </DialogDescription>
        </div>
      </div>
    </DialogHeader>
  );
}

function testLabel({ panel, test }) {
  if (panel?.name) return panel.name;
  const label = test?.name === '' ? 'Blank text' : test?.name || test?.code || 'Unnamed test';
  return test?.ordered_definition?.state === 'legacy_unknown' ? `Current label: ${label} (historical definition not recorded)` : label;
}

function OrderSummary({ order, detail }) {
  const tests = order?.order_tests || [];
  return (
    <div className="space-y-1 rounded-lg border border-border bg-muted/30 p-3 text-sm [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        {order?.patient_name && order.patient_name !== order.patient_mrn && (
          <p className="font-medium">{order.patient_name}</p>
        )}
        <p className="font-mono font-medium">MRN: {order?.patient_mrn || "Unavailable"}</p>
      </div>
      {detail && <LabPatientContext order={detail} />}
      {tests.length > 0 && (
        <p>
          <span className="text-muted-foreground">{tests.length} {tests.length === 1 ? 'test' : 'tests'} · </span>
          {tests.map(testLabel).join(', ')}
        </p>
      )}
      {order?.fasting_required && (
        <div className="flex items-center gap-1.5 text-amber-600 text-xs">
          <AlertCircle className="size-3" />
          <span>Fasting required - verify with patient</span>
        </div>
      )}
    </div>
  );
}

function RequiredMarker() {
  return <span className="text-rose-500">*</span>;
}

function FieldError({ message }) {
  if (!message) return null;

  return <p className="text-xs text-rose-500">{message}</p>;
}

function SpecimenSelectField({
  id,
  label,
  value,
  error,
  options,
  placeholder,
  onChange,
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="text-sm font-medium">
        {label} <RequiredMarker />
      </Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger
          id={id}
          className={cn("w-full", error && "border-rose-500")}
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent className="z-[200]">
          {options.map((type) => (
            <SelectItem key={type.value} value={type.value}>
              {type.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FieldError message={error} />
    </div>
  );
}

function TextInputField({
  id,
  label,
  value,
  placeholder,
  description,
  onChange,
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="text-sm font-medium">
        {label}
      </Label>
      <Input
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="font-mono text-sm"
      />
      {description && (
        <p className="text-xs text-muted-foreground">
          {description}
        </p>
      )}
    </div>
  );
}

function CollectionTimeField({ value, error, onChange }) {
  return (
    <div className="space-y-2">
      <Label htmlFor="collected_at" className="text-sm font-medium">
        Collection Time <RequiredMarker />
      </Label>
      <Input
        id="collected_at"
        type="datetime-local"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={cn(
          "font-mono text-sm",
          error && "border-rose-500"
        )}
      />
      <FieldError message={error} />
    </div>
  );
}

function SpecimenCollectionFields({ formData, errors, onChange, rust }) {
  return (
    <div className="space-y-4">
      <SpecimenSelectField
        id="specimen_type"
        label="Specimen Type"
        value={formData.specimen_type}
        error={errors.specimen_type}
        options={SPECIMEN_TYPES}
        placeholder="Select specimen type"
        onChange={(value) => onChange("specimen_type", value)}
      />
      {rust ? (
        <p className="text-sm text-muted-foreground">Collection time is recorded when you save.</p>
      ) : (
        <LegacyCollectionFields formData={formData} errors={errors} onChange={onChange} />
      )}
    </div>
  );
}

function LegacyCollectionFields({ formData, errors, onChange }) {
  return (
    <>
      <SpecimenSelectField
        id="container_type"
        label="Container Type"
        value={formData.container_type}
        error={errors.container_type}
        options={CONTAINER_TYPES}
        placeholder="Select container type"
        onChange={(value) => onChange("container_type", value)}
      />
      <TextInputField
        id="collection_site"
        label="Collection Site"
        value={formData.collection_site}
        placeholder="e.g., Left antecubital fossa"
        description="Anatomical site where specimen was collected"
        onChange={(value) => onChange("collection_site", value)}
      />
      <TextInputField
        id="volume_collected"
        label="Volume Collected"
        value={formData.volume_collected}
        placeholder="e.g., 5 mL"
        onChange={(value) => onChange("volume_collected", value)}
      />
      <CollectionTimeField
        value={formData.collected_at}
        error={errors.collected_at}
        onChange={(value) => onChange("collected_at", value)}
      />
    </>
  );
}

function SpecimenCollectionFooter({ isSubmitting, onCancel, onSubmit }) {
  return (
    <DialogFooter>
      <Button
        variant="outline"
        onClick={onCancel}
        disabled={isSubmitting}
      >
        Cancel
      </Button>
      <Button
        onClick={onSubmit}
        disabled={isSubmitting}
        className="font-medium"
      >
        {isSubmitting ? (
          <>
            <LoadingSpinner className="size-4 mr-2" />
            Collecting…
          </>
        ) : (
          <>
            <Droplet className="size-4 mr-2" />
            Collect Specimen
          </>
        )}
      </Button>
    </DialogFooter>
  );
}

/**
 * SpecimenCollectionDialog - Dialog for recording specimen collection
 *
 * Features:
 * - Specimen type selection based on ordered tests
 * - Rust records specimen type and the server time
 * - Legacy also collects container, site, volume and the local collection time
 */
const SpecimenCollectionDialog = ({
  open,
  onOpenChange,
  order,
  onSuccess,
  fromOrderPanel = false,
}) => {
  const rust = isRustV2ApiMode();
  const [formData, setFormData] = useState({
    specimen_type: "",
    container_type: "",
    collection_site: "",
    volume_collected: "",
    collected_at: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
  });
  const [errors, setErrors] = useState({});

  const createSpecimenMutation = useCreateLabSpecimen();
  const collectOrderMutation = useCollectLabOrder();

  // Validate form
  const validateForm = () => {
    const newErrors = {};

    if (!formData.specimen_type) {
      newErrors.specimen_type = "Specimen type is required";
    }

    if (!rust && !formData.container_type) {
      newErrors.container_type = "Container type is required";
    }

    if (!rust && !formData.collected_at) {
      newErrors.collected_at = "Collection time is required";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  // Handle form submission
  const handleSubmit = async () => {
    if (!order?.id || !validateForm()) return;

    try {
      // Create specimen
      await createSpecimenMutation.mutateAsync({
        order: order.id,
        specimen_type: formData.specimen_type,
        ...(!rust && {
          container_type: formData.container_type,
          collection_site: formData.collection_site || "",
          volume_collected: formData.volume_collected || "",
          collected_at: new Date(formData.collected_at).toISOString(),
        }),
      });

      // Rust records collection and the applicable order transition together.
      if (!rust) await collectOrderMutation.mutateAsync(order.id);

      toast.success("Specimen collected");

      // Reset form
      setFormData({
        specimen_type: "",
        container_type: "",
        collection_site: "",
        volume_collected: "",
        collected_at: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
      });
      setErrors({});

      onOpenChange(false);
      onSuccess?.();
    } catch (error) {
      toast.error("Failed to collect specimen", {
        description: error.message || "Please try again",
      });
    }
  };

  // Handle input change
  const updateSpecimenField = (field, value) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    // Clear error when field is updated
    if (errors[field]) {
      setErrors((prev) => ({ ...prev, [field]: null }));
    }
  };

  const isSubmitting = createSpecimenMutation.isPending || collectOrderMutation.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn("max-h-[90dvh] overflow-y-auto sm:max-w-lg", fromOrderPanel && "z-[150]")}
        overlayClassName={fromOrderPanel ? 'z-[140]' : undefined}>
        <SpecimenCollectionHeader orderNumber={order?.order_number} />
        {rust && open && !fromOrderPanel && order?.patient_id ? (
          <SelectedOrderDetail orderId={order.id} patientId={order.patient_id}>
            {detail => <OrderSummary order={detail ?? order} detail={detail} />}
          </SelectedOrderDetail>
        ) : <OrderSummary order={order} detail={rust && fromOrderPanel ? order : null} />}
        <SpecimenCollectionFields
          formData={formData}
          errors={errors}
          onChange={updateSpecimenField}
          rust={rust}
        />
        <SpecimenCollectionFooter
          isSubmitting={isSubmitting}
          onCancel={() => onOpenChange(false)}
          onSubmit={handleSubmit}
        />
      </DialogContent>
    </Dialog>
  );
};

export { SpecimenCollectionDialog };
export default SpecimenCollectionDialog;
