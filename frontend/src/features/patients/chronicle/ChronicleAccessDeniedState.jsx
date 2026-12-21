import BreakGlassDialog from '@/components/chronicle/BreakGlassDialog';
import { Button } from '@/components/ui/button';
import { ChronicleEmergencyAccess } from './ChronicleEmergencyAccess';

export function ChronicleAccessDeniedState({
  breakGlassExpiresAt,
  breakGlassReason,
  breakGlassError,
  breakGlassRefreshError,
  breakGlassUnconfirmed,
  breakGlassStatusError,
  canRequestBreakGlass,
  isBreakGlassOpen,
  isSubmitting,
  pageMeta,
  patient,
  patientName,
  rustV2Mode,
  onBreakGlassOpenChange,
  onBreakGlassReasonChange,
  onBreakGlassSubmit,
  onBreakGlassEnd,
  onBreakGlassRefresh,
}) {
  // A denied V2 startup cannot authorize identity from an earlier chart read.
  const patientDetails = rustV2Mode ? null : patient?.local_data || patient;
  const displayName = rustV2Mode ? null : patientName;
  const patientMrn = patientDetails?.medical_record_number || patientDetails?.mrn;

  return (
    <>
      {pageMeta}
      <div className="min-h-[calc(100svh-10rem)] bg-transparent">
        <div className="mx-auto flex max-w-3xl flex-col px-3 py-6 sm:px-6 sm:py-12">
          <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="badge-chronicle-rose text-xs">
                  Access Restricted
                </span>
                {breakGlassExpiresAt && (
                  <span className="badge-chronicle-amber text-xs">
                    Break-glass active
                  </span>
                )}
              </div>

              <div className="space-y-2">
                <h1 className="font-display text-2xl text-foreground">
                  Team-based access required
                </h1>
                <p className="text-sm text-muted-foreground">
                  An assignment alone does not grant access to this chart. Ask your clinical
                  access administrator to check your care team and permissions.
                </p>
              </div>

              {(displayName || patientMrn) && <div className="rounded-xl border border-border/70 bg-background/60 p-4">
                <p className="font-mono text-xs uppercase tracking-[0.2em] text-muted-foreground">
                  Patient
                </p>
                {displayName && <p className="text-sm text-foreground">{displayName}</p>}
                {patientMrn && (
                  <p className="text-xs text-muted-foreground">MRN {patientMrn}</p>
                )}
              </div>}

              {rustV2Mode && canRequestBreakGlass && (breakGlassExpiresAt || breakGlassRefreshError || breakGlassUnconfirmed || breakGlassStatusError) ? (
                <ChronicleEmergencyAccess expiresAt={breakGlassExpiresAt} busy={isSubmitting} error={breakGlassError} refreshError={breakGlassRefreshError} unconfirmed={breakGlassUnconfirmed} statusError={breakGlassStatusError} onEnd={onBreakGlassEnd} onRefresh={onBreakGlassRefresh} />
              ) : canRequestBreakGlass ? (
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    className="h-auto max-w-full whitespace-normal"
                    onClick={() => onBreakGlassOpenChange(true)}
                    disabled={isSubmitting}
                  >
                    Request Break-Glass Access
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    Request temporary access only for urgent care. All access is audited.
                  </span>
                </div>
              ) : rustV2Mode ? (
                <p className="text-xs text-muted-foreground">
                  Emergency access requires the dedicated break-glass permission.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Break-glass access is available to clinical staff only.
                </p>
              )}
            </div>
          </div>
        </div>

        {canRequestBreakGlass && (
          <BreakGlassDialog
            open={isBreakGlassOpen}
            onOpenChange={onBreakGlassOpenChange}
            patientName={displayName}
            patientMrn={patientMrn}
            reason={breakGlassReason}
            onReasonChange={onBreakGlassReasonChange}
            onSubmit={onBreakGlassSubmit}
            isSubmitting={isSubmitting}
            rustV2Mode={rustV2Mode}
            error={breakGlassError}
            ttlMinutes={rustV2Mode ? 120 : 30}
          />
        )}
      </div>
    </>
  );
}
