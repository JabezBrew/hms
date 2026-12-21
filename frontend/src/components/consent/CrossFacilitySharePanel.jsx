import { copySensitiveText } from '@/lib/sensitiveClipboard';
import Shield from 'lucide-react/dist/esm/icons/shield.js';
import Send from 'lucide-react/dist/esm/icons/send.js';
import KeyRound from 'lucide-react/dist/esm/icons/key-round.js';
import Building2 from 'lucide-react/dist/esm/icons/building-2.js';
import ClipboardCopy from 'lucide-react/dist/esm/icons/clipboard-copy.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import { useMemo, useReducer, useRef } from "react";
import { Badge } from "@/components/ui/badge";
import { SlideOver } from '@/components/ui/SlideOver';
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { isRustV2ApiMode } from "@/lib/api/v2/runtime";

import {
  useCreateConsentGrant,
  useCreateCrossFacilityReferral,
  useIssueConsentToken,
} from "@/hooks/useConsentQueries";
import { useCreateRecordExport } from "@/hooks/useInteropQueries";

const STEP_CONFIG = [
  {
    id: "referral",
    title: "Referral Request",
    description: "Notify the receiving facility and establish intent.",
    icon: Send,
  },
  {
    id: "consent",
    title: "Consent Grant",
    description: "Document patient consent for cross-facility access.",
    icon: Shield,
  },
  {
    id: "token",
    title: "Access Token",
    description: "Issue a time-bound token for record sharing.",
    icon: KeyRound,
  },
];

const INITIAL_SHARE_STATE = {
  consent: null,
  consentReason: "",
  expiresInDays: "",
  exportJob: null,
  issuedToken: null,
  reasonCode: "",
  stepIndex: 0,
  targetFacilityCode: "",
};

function sharePanelReducer(state, action) {
  switch (action.type) {
    case "field":
      return { ...state, [action.name]: action.value };
    case "advance":
      return { ...state, stepIndex: Math.min(state.stepIndex + 1, action.maxStepIndex) };
    case "back":
      return { ...state, stepIndex: Math.max(state.stepIndex - 1, 0) };
    default:
      return state;
  }
}

const CrossFacilitySharePanel = ({ open, onClose, patient, patientIdentityId }) => {
  if (!open || isRustV2ApiMode()) {
    return null;
  }

  return (
    <CrossFacilitySharePanelContent
      onClose={onClose}
      patient={patient}
      patientIdentityId={patientIdentityId}
    />
  );
};

function CrossFacilitySharePanelContent({ onClose, patient, patientIdentityId }) {
  const [shareState, dispatchShare] = useReducer(sharePanelReducer, INITIAL_SHARE_STATE);
  const referralRef = useRef(null);
  const {
    consent,
    consentReason,
    expiresInDays,
    exportJob,
    issuedToken,
    reasonCode,
    stepIndex,
    targetFacilityCode,
  } = shareState;

  const updateShareField = (name, value) => dispatchShare({ type: "field", name, value });

  const referralMutation = useCreateCrossFacilityReferral();
  const consentMutation = useCreateConsentGrant();
  const tokenMutation = useIssueConsentToken();
  const exportMutation = useCreateRecordExport();
  const patientName = useMemo(() => {
    if (!patient) return "Patient";
    const details = patient?.local_data?.user_details || patient?.user_details;
    if (details) {
      return `${details.first_name || ""} ${details.last_name || ""}`.trim() || "Patient";
    }
    return patient?.name || patient?.full_name || "Patient";
  }, [patient]);

  const safeStepIndex = Math.min(stepIndex, STEP_CONFIG.length - 1);
  const currentStep = STEP_CONFIG[safeStepIndex];
  const patientShareId = patientIdentityId;
  const identityMissing = !patientShareId;

  const handleCreateReferral = async () => {
    if (!patientShareId) {
      toast.error("Missing MPI identity", { description: "Patient identity is required." });
      return;
    }
    if (!targetFacilityCode.trim()) {
      toast.error("Target facility required");
      return;
    }

    try {
      const created = await referralMutation.mutateAsync({
        patient_identity_id: patientShareId,
        target_facility_code: targetFacilityCode.trim().toUpperCase(),
        reason_code: reasonCode.trim(),
      });
      referralRef.current = created;
      dispatchShare({ type: "advance", maxStepIndex: STEP_CONFIG.length - 1 });
      toast.success("Referral requested", {
        description: `Referral sent to ${created.target_facility_code}.`,
      });
    } catch (error) {
      toast.error("Referral failed", { description: error.message || "Please try again." });
    }
  };

  const handleGrantConsent = async () => {
    if (!patientShareId) {
      toast.error("Missing MPI identity", { description: "Patient identity is required." });
      return;
    }
    if (!targetFacilityCode.trim()) {
      toast.error("Target facility required");
      return;
    }

    let expiresAt = null;
    if (expiresInDays) {
      const days = Number(expiresInDays);
      if (Number.isFinite(days) && days > 0) {
        const date = new Date();
        date.setDate(date.getDate() + days);
        expiresAt = date.toISOString();
      }
    }

    try {
      const created = await consentMutation.mutateAsync({
        patient_identity_id: patientShareId,
        target_facility_code: targetFacilityCode.trim().toUpperCase(),
        scope: "full_record",
        reason: consentReason.trim(),
        expires_at: expiresAt,
      });
      updateShareField("consent", created);
      dispatchShare({ type: "advance", maxStepIndex: STEP_CONFIG.length - 1 });
      toast.success("Consent granted", {
        description: `Consent active for ${created.target_facility_code}.`,
      });
    } catch (error) {
      toast.error("Consent failed", { description: error.message || "Please try again." });
    }
  };

  const handleIssueToken = async () => {
    if (!consent?.id) {
      toast.error("Consent required", { description: "Create a consent grant first." });
      return;
    }

    try {
      const response = await tokenMutation.mutateAsync({
        consentId: consent.id,
        payload: {
          target_facility_code: consent.target_facility_code,
          ttl_seconds: 3600,
        },
      });
      updateShareField("issuedToken", response.token);
      toast.success("Access token issued");
    } catch (error) {
      toast.error("Token issuance failed", { description: error.message || "Please try again." });
    }
  };

  const handleCreateExport = async () => {
    if (!issuedToken) {
      toast.error("Token required", { description: "Issue an access token first." });
      return;
    }
    if (!patientShareId) {
      toast.error("Missing MPI identity");
      return;
    }

    try {
      const response = await exportMutation.mutateAsync({
        patient_identity_id: patientShareId,
        target_facility_code: consent?.target_facility_code || targetFacilityCode.trim().toUpperCase(),
        consent_token: issuedToken,
      });
      updateShareField("exportJob", response);
      toast.success("Export queued", {
        description: `Export job ${response.id} created.`,
      });
    } catch (error) {
      toast.error("Export failed", { description: error.message || "Please try again." });
    }
  };

  const handleCopyExportId = async () => {
    if (!exportJob?.id) return;
    try {
      if (!await copySensitiveText(exportJob.id)) return;
      toast.success("Export ID copied");
    } catch {
      toast.error("Copy failed", { description: "Please copy manually." });
    }
  };

  const handleCopyToken = async () => {
    if (!issuedToken) return;
    try {
      if (!await copySensitiveText(issuedToken)) return;
      toast.success("Token copied to clipboard");
    } catch {
      toast.error("Copy failed", { description: "Please copy manually." });
    }
  };

  return (
    <SlideOver
      data-chronicle-split=""
      open
      onClose={onClose}
      title="Cross-Facility Share"
      header={<SharePanelHeader patientName={patientName} onClose={onClose} />}
      bodyClassName="contents"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
        {identityMissing && <MissingIdentityNotice />}
        <WorkflowStepSummary
          currentStep={currentStep}
          safeStepIndex={safeStepIndex}
          workflowSteps={STEP_CONFIG}
        />
        <WorkflowStepPills safeStepIndex={safeStepIndex} workflowSteps={STEP_CONFIG} />
        <ShareStepFields
          consentReason={consentReason}
          currentStepId={currentStep.id}
          expiresInDays={expiresInDays}
          exportJob={exportJob}
          issuedToken={issuedToken}
          onCopyExportId={handleCopyExportId}
          onCopyToken={handleCopyToken}
          onIssueToken={handleIssueToken}
          onUpdateField={updateShareField}
          reasonCode={reasonCode}
          targetFacilityCode={targetFacilityCode}
          tokenPending={tokenMutation.isPending}
        />
      </div>

      <SharePanelFooter
        consentPending={consentMutation.isPending}
        currentStepId={currentStep.id}
        exportPending={exportMutation.isPending}
        identityMissing={identityMissing}
        issuedToken={issuedToken}
        onBack={() => dispatchShare({ type: "back" })}
        onClose={onClose}
        onCreateExport={handleCreateExport}
        onCreateReferral={handleCreateReferral}
        onGrantConsent={handleGrantConsent}
        onIssueToken={handleIssueToken}
        referralPending={referralMutation.isPending}
        safeStepIndex={safeStepIndex}
        tokenPending={tokenMutation.isPending}
      />
    </SlideOver>
  );
}

function SharePanelHeader({ patientName, onClose }) {
  return (
    <header className="flex items-center justify-between gap-2 px-4 py-3 sm:px-6 border-b border-border bg-card">
      <div className="flex min-w-0 items-center gap-3 [overflow-wrap:anywhere]">
        <div className="p-2 rounded-lg bg-secondary text-secondary-foreground">
          <Shield className="size-5" />
        </div>
        <div>
          <h2 className="font-display text-xl text-foreground">Cross-Facility Share</h2>
          <p className="font-mono text-xs text-muted-foreground mt-0.5">
            {patientName}
          </p>
        </div>
      </div>
      <Button variant="ghost" size="icon" aria-label="Close sharing panel" onClick={onClose}>
        <X className="size-4" />
      </Button>
    </header>
  );
}

function MissingIdentityNotice() {
  return (
    <Card className="border border-destructive/40 bg-destructive/5">
      <CardContent className="p-4 text-sm text-destructive">
        MPI identity is missing for this patient. Create the patient identity before sharing records.
      </CardContent>
    </Card>
  );
}

function WorkflowStepSummary({ currentStep, safeStepIndex, workflowSteps }) {
  return (
    <Card className="border border-border">
      <CardContent className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="space-y-1">
            <p className="font-heading text-sm text-muted-foreground">Workflow step</p>
            <p className="font-display text-lg text-foreground">{currentStep.title}</p>
          </div>
          <Badge variant="secondary" className="font-mono text-xs">
            Step {safeStepIndex + 1} of {workflowSteps.length}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">{currentStep.description}</p>
      </CardContent>
    </Card>
  );
}

function WorkflowStepPills({ safeStepIndex, workflowSteps }) {
  return (
    <div className="flex min-w-0 items-center gap-3 [overflow-wrap:anywhere]">
      {workflowSteps.map((step, index) => {
        const StepIcon = step.icon;
        const isActive = index === safeStepIndex;
        const isDone = index < safeStepIndex;
        return (
          <div
            key={step.id}
            className={cn(
              "flex items-center gap-2 rounded-full px-3 py-1.5 border text-xs font-mono",
              isActive && "border-primary text-secondary-foreground bg-secondary",
              isDone && "badge-chronicle-emerald",
              !isActive && !isDone && "border-border text-muted-foreground"
            )}
          >
            <StepIcon className="size-3.5" />
            {step.title}
          </div>
        );
      })}
    </div>
  );
}

function ShareStepFields({
  consentReason,
  currentStepId,
  expiresInDays,
  exportJob,
  issuedToken,
  onCopyExportId,
  onCopyToken,
  onIssueToken,
  onUpdateField,
  reasonCode,
  targetFacilityCode,
  tokenPending,
}) {
  return (
    <div className="space-y-6">
      <TargetFacilityField
        onChange={(value) => onUpdateField("targetFacilityCode", value)}
        value={targetFacilityCode}
      />

      {currentStepId === "referral" && (
        <ReferralReasonField
          onChange={(value) => onUpdateField("reasonCode", value)}
          value={reasonCode}
        />
      )}

      {currentStepId === "consent" && (
        <ConsentGrantFields
          consentReason={consentReason}
          expiresInDays={expiresInDays}
          onUpdateField={onUpdateField}
        />
      )}

      {currentStepId === "token" && (
        <TokenSharePanel
          exportJob={exportJob}
          issuedToken={issuedToken}
          onCopyExportId={onCopyExportId}
          onCopyToken={onCopyToken}
          onIssueToken={onIssueToken}
          tokenPending={tokenPending}
        />
      )}
    </div>
  );
}

function TargetFacilityField({ value, onChange }) {
  return (
    <div className="space-y-2">
      <Label className="font-mono text-xs uppercase text-muted-foreground">
        Target Facility Code
      </Label>
      <div className="relative">
        <Building2 className="size-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
        <Input
          value={value}
          onChange={(event) => onChange(event.target.value.toUpperCase())}
          placeholder="E.g. REGIONAL-01"
          className="pl-9 font-mono"
        />
      </div>
    </div>
  );
}

function ReferralReasonField({ value, onChange }) {
  return (
    <div className="space-y-2">
      <Label className="font-mono text-xs uppercase text-muted-foreground">
        Referral Reason Code
      </Label>
      <Input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="E.g. CARDIO, TRANSFER"
        className="font-mono"
      />
    </div>
  );
}

function ConsentGrantFields({ consentReason, expiresInDays, onUpdateField }) {
  return (
    <>
      <div className="space-y-2">
        <Label className="font-mono text-xs uppercase text-muted-foreground">
          Consent Summary
        </Label>
        <Textarea
          value={consentReason}
          onChange={(event) => onUpdateField("consentReason", event.target.value)}
          placeholder="Document the patient consent discussion..."
          className="min-h-[120px]"
        />
      </div>
      <div className="space-y-2">
        <Label className="font-mono text-xs uppercase text-muted-foreground">
          Expiration (days)
        </Label>
        <Input
          value={expiresInDays}
          onChange={(event) => onUpdateField("expiresInDays", event.target.value)}
          placeholder="Leave blank for no expiration"
          className="font-mono"
        />
      </div>
    </>
  );
}

function TokenSharePanel({
  exportJob,
  issuedToken,
  onCopyExportId,
  onCopyToken,
  onIssueToken,
  tokenPending,
}) {
  return (
    <div className="space-y-3">
      <Label className="font-mono text-xs uppercase text-muted-foreground">
        Access Token
      </Label>
      <div className="rounded-lg border border-border bg-muted/50 p-3 font-mono text-xs break-all">
        {issuedToken || "Issue a token to share with the receiving facility."}
      </div>
      {issuedToken && (
        <TokenActions
          onCopyToken={onCopyToken}
          onIssueToken={onIssueToken}
          tokenPending={tokenPending}
        />
      )}

      <ExportBundlePanel exportJob={exportJob} onCopyExportId={onCopyExportId} />

      <p className="text-xs text-muted-foreground">
        Share the token and export job ID with the receiving facility to retrieve the bundle.
      </p>
    </div>
  );
}

function TokenActions({ onCopyToken, onIssueToken, tokenPending }) {
  return (
    <div className="flex items-center gap-2">
      <Button variant="outline" size="sm" onClick={onCopyToken} className="font-mono text-xs">
        <ClipboardCopy className="size-3.5 mr-2" />
        Copy Token
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={onIssueToken}
        className="font-mono text-xs"
        disabled={tokenPending}
      >
        Re-issue Token
      </Button>
    </div>
  );
}

function ExportBundlePanel({ exportJob, onCopyExportId }) {
  return (
    <div className="border-t border-border pt-3 space-y-3">
      <Label className="font-mono text-xs uppercase text-muted-foreground">
        Export Bundle
      </Label>
      {exportJob ? (
        <ExportJobDetails exportJob={exportJob} onCopyExportId={onCopyExportId} />
      ) : (
        <p className="text-xs text-muted-foreground">
          Queue a record export bundle after issuing the token.
        </p>
      )}
    </div>
  );
}

function ExportJobDetails({ exportJob, onCopyExportId }) {
  return (
    <div className="space-y-2 text-xs text-muted-foreground">
      <div className="flex items-center justify-between">
        <span className="font-mono">Job ID</span>
        <span className="font-mono text-foreground">{exportJob.id}</span>
      </div>
      <div className="flex items-center justify-between">
        <span className="font-mono">Status</span>
        <Badge variant="secondary" className="font-mono text-xs">
          {exportJob.status}
        </Badge>
      </div>
      {exportJob.expires_at && (
        <div className="flex items-center justify-between">
          <span className="font-mono">Expires</span>
          <span className="font-mono">
            {new Date(exportJob.expires_at).toLocaleString()}
          </span>
        </div>
      )}
      <Button
        variant="outline"
        size="sm"
        onClick={onCopyExportId}
        className="font-mono text-xs"
      >
        <ClipboardCopy className="size-3.5 mr-2" />
        Copy Export ID
      </Button>
    </div>
  );
}

function SharePanelFooter({
  consentPending,
  currentStepId,
  exportPending,
  identityMissing,
  issuedToken,
  onBack,
  onClose,
  onCreateExport,
  onCreateReferral,
  onGrantConsent,
  onIssueToken,
  referralPending,
  safeStepIndex,
  tokenPending,
}) {
  return (
    <footer className="border-t border-border p-4 flex items-center justify-between">
      <Button variant="ghost" onClick={onClose} className="font-mono text-xs">
        Cancel
      </Button>
      <div className="flex items-center gap-2">
        {safeStepIndex > 0 && (
          <Button
            variant="outline"
            onClick={onBack}
            className="font-mono text-xs"
          >
            Back
          </Button>
        )}

        {currentStepId === "referral" && (
          <Button
            onClick={onCreateReferral}
            className="font-mono text-xs"
            disabled={identityMissing || referralPending}
          >
            {referralPending ? "Sending..." : "Send Referral"}
          </Button>
        )}

        {currentStepId === "consent" && (
          <Button
            onClick={onGrantConsent}
            className="font-mono text-xs"
            disabled={identityMissing || consentPending}
          >
            {consentPending ? "Saving..." : "Grant Consent"}
          </Button>
        )}

        {currentStepId === "token" && (
          <TokenStepAction
            exportPending={exportPending}
            identityMissing={identityMissing}
            issuedToken={issuedToken}
            onCreateExport={onCreateExport}
            onIssueToken={onIssueToken}
            tokenPending={tokenPending}
          />
        )}
      </div>
    </footer>
  );
}

function TokenStepAction({
  exportPending,
  identityMissing,
  issuedToken,
  onCreateExport,
  onIssueToken,
  tokenPending,
}) {
  let buttonLabel = "Issue Token";
  if (tokenPending) {
    buttonLabel = "Issuing...";
  } else if (exportPending) {
    buttonLabel = "Queueing...";
  } else if (issuedToken) {
    buttonLabel = "Queue Export Bundle";
  }

  return (
    <Button
      onClick={issuedToken ? onCreateExport : onIssueToken}
      className="font-mono text-xs"
      disabled={tokenPending || exportPending || identityMissing}
    >
      {buttonLabel}
    </Button>
  );
}

export default CrossFacilitySharePanel;
