import { Link } from 'react-router-dom';
import BreakGlassDialog from '@/components/chronicle/BreakGlassDialog';
import { Button } from '@/components/ui/button';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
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
  patientVisibility,
  patient,
  patientName,
  rustV2Mode,
  onBreakGlassOpenChange,
  onBreakGlassReasonChange,
  onBreakGlassSubmit,
  onBreakGlassEnd,
  onBreakGlassRefresh,
}) {
  const pageMeta = usePageMeta({
    title: 'Chart access restricted | Hospital Management System',
    breadcrumbs: [{ label: 'Patients', path: '/patients' }, { label: 'Patient Chronicle' }],
  });
  // A denied V2 startup cannot authorize identity from an earlier chart read.
  const patientDetails = rustV2Mode ? null : patient?.local_data || patient;
  const displayName = rustV2Mode ? null : patientName;
  const patientMrn = patientDetails?.medical_record_number || patientDetails?.mrn;

  const demographicsOnly = rustV2Mode && Array.isArray(patientVisibility)
    && patientVisibility.length === 1 && patientVisibility[0] === 'demographics';
  const reviewEmergencyAccess = rustV2Mode && canRequestBreakGlass
    && (breakGlassExpiresAt || breakGlassRefreshError || breakGlassUnconfirmed || breakGlassStatusError);

  return (
    <>
      {pageMeta}
      <div className="mx-auto max-w-xl px-3 py-6 sm:px-6 sm:py-12">
        <section className="space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-6" aria-labelledby="restricted-chart">
          <div className="space-y-2">
            <h1 id="restricted-chart" className="font-display text-2xl text-foreground">
              Chart access restricted
            </h1>
            <p className="text-sm text-muted-foreground">
              {demographicsOnly
                ? 'Your account can view patient demographics only. Ask an administrator for clinical chart access.'
                : 'Ask an administrator to check your clinical permissions and, if required, your care team assignment.'}
            </p>
          </div>

          {(displayName || patientMrn) && (
            <div>
              {displayName && <p className="text-sm text-foreground">{displayName}</p>}
              {patientMrn && <p className="font-mono text-xs text-muted-foreground">MRN {patientMrn}</p>}
            </div>
          )}

          <Button asChild className="h-auto min-h-10 max-w-full whitespace-normal">
            <Link to="/patients" replace>Back to Patient Directory</Link>
          </Button>

          {reviewEmergencyAccess ? (
            <ChronicleEmergencyAccess
              expiresAt={breakGlassExpiresAt}
              busy={isSubmitting}
              error={breakGlassError}
              refreshError={breakGlassRefreshError}
              unconfirmed={breakGlassUnconfirmed}
              statusError={breakGlassStatusError}
              onEnd={onBreakGlassEnd}
              onRefresh={onBreakGlassRefresh}
            />
          ) : canRequestBreakGlass ? (
            <div className="space-y-2 border-t pt-4">
              <p className="text-sm text-muted-foreground">
                Emergency access is temporary and audited. Use it only for urgent care.
              </p>
              <Button
                type="button"
                variant="outline"
                className="h-auto min-h-10 max-w-full whitespace-normal"
                onClick={() => onBreakGlassOpenChange(true)}
                disabled={isSubmitting}
              >
                Request Break-Glass Access
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              Emergency access is unavailable for this account.
            </p>
          )}
        </section>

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
