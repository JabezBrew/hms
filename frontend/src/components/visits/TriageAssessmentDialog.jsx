import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Dialog, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useTriageActions } from '@/hooks/useVisitQueries';
import { invalidateChartEntryMutationQueries, useCreateChartEntries } from '@/hooks/useChartQueries';
import { TriageDialogContent } from '@/features/triage/components/TriageDialogContent';
import { recordTriageVitals } from '@/features/triage/api/assessment';
import { ChronicleIntentLink } from '@/features/patients/components/ChronicleIntentLink';
import { useAuth } from '@/lib/auth';
import { userHasCapability } from '@/shared/lib/access';
import { getV2ClientScopeKey } from '@/lib/api/v2/client';
import { currentNetworkAuthorityScope, currentNetworkReadOwnerValue } from '@/lib/api/v2/networkAccessGuard';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { toast } from 'sonner';

const acuities = [
  { value: 'emergency', label: 'Emergency', tone: 'text-[var(--chronicle-rose-foreground)]' },
  { value: 'urgent', label: 'Urgent', tone: 'text-[var(--chronicle-amber-foreground)]' },
  { value: 'routine', label: 'Routine', tone: 'text-[var(--chronicle-sky-foreground)]' },
];

const vitalFields = [
  { name: 'temperature', label: 'Temperature (C)', fractional: true },
  { name: 'pulse', label: 'Pulse (bpm)' },
  { name: 'respiratory_rate', label: 'Respiratory Rate (/min)' },
  { name: 'oxygen_saturation', label: 'Oxygen Saturation (%)' },
  { name: 'systolic', label: 'Systolic (mmHg)' },
  { name: 'diastolic', label: 'Diastolic (mmHg)' },
  { name: 'weight', label: 'Weight (kg)', fractional: true },
  { name: 'height', label: 'Height (cm)', fractional: true, rustOnly: true },
  { name: 'blood_glucose', label: 'Glucose (mmol/L)', fractional: true, rustOnly: true },
  { name: 'pain_score', label: 'Pain (0–10)', rustOnly: true },
];

const optionalNumericField = z.string().trim().optional().refine(
  (value) => value === undefined || value === '' || Number.isFinite(Number(value)),
  'Enter a number'
);

const triageSchema = z.object({
  priority: z.enum(['emergency', 'urgent', 'routine']),
  temperature: optionalNumericField,
  pulse: optionalNumericField,
  respiratory_rate: optionalNumericField,
  systolic: optionalNumericField,
  diastolic: optionalNumericField,
  oxygen_saturation: optionalNumericField,
  weight: optionalNumericField,
  height: optionalNumericField,
  pain_score: optionalNumericField,
  blood_glucose: optionalNumericField,
  notes: z.string().optional(),
}).superRefine((data, ctx) => {
  // Rust validates the trimmed UTF-8 length. Do that before any independent
  // Chronicle write so an oversized note cannot leave a partial assessment.
  if (isRustV2ApiMode() && new TextEncoder().encode(data.notes?.trim() ?? '').length > 4000) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['notes'], message: 'Shorten the notes to 4,000 bytes or less.' });
  }
  for (const field of isRustV2ApiMode() ? ['height', 'weight', 'blood_glucose'] : []) {
    if (data[field] && (!(Number(data[field]) > 0) || !/^\d*\.?\d+$/.test(data[field]) || data[field].length > 12)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: 'Enter a positive measurement' });
    }
  }
  if (data.pain_score && !/^(?:[0-9]|10)$/.test(data.pain_score)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pain_score'], message: 'Enter a whole score from 0 to 10' });
  }
  const hasSystolic = Boolean(data.systolic);
  const hasDiastolic = Boolean(data.diastolic);
  if (hasSystolic !== hasDiastolic) {
    const path = hasSystolic ? ['diastolic'] : ['systolic'];
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path,
      message: 'Enter both blood pressure values',
    });
  }
});

function hasValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function getEntryPatientId(entry) {
  if (!entry) return null;
  if (entry.patient_id) return entry.patient_id;
  if (typeof entry.patient === 'object') return entry.patient?.id || entry.patient?.uuid || null;
  return entry.patient || null;
}

function getEntryEncounterId(entry) {
  if (!entry) return null;
  if (entry.encounter_id) return entry.encounter_id;
  if (typeof entry.encounter === 'object') return entry.encounter?.id || entry.encounter?.uuid || null;
  return entry.encounter || null;
}

function getEntryVisitId(entry) {
  if (!entry) return null;
  if (entry.visit_id) return entry.visit_id;
  if (typeof entry.visit === 'object') return entry.visit?.id || entry.visit?.uuid || null;
  return entry.visit || null;
}

function addVitalEntry(entries, data, field, entryType, unit, patientId, measuredAt, context) {
  if (!hasValue(data[field])) return;
  entries.push({
    patient_id: patientId,
    ...context,
    entry_type: entryType,
    measured_at: measuredAt,
    value: String(data[field]).trim(),
    unit,
  });
}

function buildVitalChartEntries(data, patientId, context = {}) {
  const measuredAt = new Date().toISOString();
  const entries = [];
  const chartContext = {
    ...(context.encounterId ? { encounter_id: context.encounterId } : {}),
    ...(context.visitId ? { visit_id: context.visitId } : {}),
  };

  addVitalEntry(entries, data, 'temperature', 'temperature', 'C', patientId, measuredAt, chartContext);
  addVitalEntry(entries, data, 'pulse', 'pulse', 'bpm', patientId, measuredAt, chartContext);
  addVitalEntry(entries, data, 'respiratory_rate', 'respiratory_rate', '/min', patientId, measuredAt, chartContext);
  addVitalEntry(entries, data, 'oxygen_saturation', 'oxygen_saturation', '%', patientId, measuredAt, chartContext);
  addVitalEntry(entries, data, 'weight', 'weight', 'kg', patientId, measuredAt, chartContext);

  if (isRustV2ApiMode()) {
    addVitalEntry(entries, data, 'height', 'height', 'cm', patientId, measuredAt, chartContext);
    addVitalEntry(entries, data, 'blood_glucose', 'blood_glucose', 'mmol/L', patientId, measuredAt, chartContext);
    addVitalEntry(entries, data, 'pain_score', 'pain_score', '/10', patientId, measuredAt, chartContext);
  }
  if (hasValue(data.systolic) && hasValue(data.diastolic)) {
    entries.push({
      patient_id: patientId,
      ...chartContext,
      entry_type: 'blood_pressure',
      measured_at: measuredAt,
      value: `${String(data.systolic).trim()}/${String(data.diastolic).trim()}`,
      unit: 'mmHg',
    });
  }

  return entries;
}

/**
 * TriageAssessmentDialog - Dialog for performing triage assessment
 *
 * @param {Object} props
 * @param {boolean} props.open - Whether dialog is open
 * @param {Function} props.onClose - Close handler
 * @param {Object} props.entry - Triage queue entry
 * @param {Function} props.onSuccess - Success callback
 */
export function TriageAssessmentDialog({ open, onClose, entry, onSuccess }) {
  if (!entry) return null;

  return (
    <TriageAssessmentForm
      key={`${entry.id}:${open ? 'open' : 'closed'}`}
      open={open}
      entry={entry}
      onClose={onClose}
      onSuccess={onSuccess}
    />
  );
}

function TriageAssessmentForm({ open, entry, onClose, onSuccess }) {
  const formId = useId();
  const { triagePatient } = useTriageActions();
  const createChartEntries = useCreateChartEntries();
  const client = useQueryClient();
  const { user } = useAuth();
  const rust = isRustV2ApiMode();
  const canRecordVitals = !rust || (userHasCapability(user, 'clinical_documentation.manage')
    && user?.accessContext?.features?.includes('encounters')
    && user?.accessContext?.patient_visibility?.includes('full_clinical'));
  const [recording, setRecording] = useState(null);
  const request = useRef(null);
  const notice = useRef(null);
  useLayoutEffect(() => () => { request.current = null; }, []);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    reset,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(triageSchema),
    defaultValues: {
      priority: entry?.priority || 'routine',
      temperature: '',
      pulse: '',
      respiratory_rate: '',
      systolic: '',
      diastolic: '',
      oxygen_saturation: '',
      weight: '',
      height: '',
      blood_glucose: '',
      pain_score: '',
      notes: '',
    },
  });

  const priority = watch('priority');

  const onSubmit = async (data) => {
    if (request.current || recording?.unconfirmed.length) return;
    const patientId = getEntryPatientId(entry);
    const vitalEntries = patientId
      ? buildVitalChartEntries(data, patientId, {
          encounterId: getEntryEncounterId(entry),
          visitId: getEntryVisitId(entry),
        })
      : [];

    if (!patientId && vitalFields.some(({ name }) => hasValue(data[name]))) {
      toast.error('Patient context is required before vitals can be recorded');
      return;
    }

    if (rust && vitalEntries.length && (!canRecordVitals || !entry.visit_id)) {
      toast.error('Check clinical access and the current visit before recording vitals.');
      return;
    }
    const attempt = {};
    request.current = attempt;
    const transport = getV2ClientScopeKey();
    const authority = currentNetworkAuthorityScope();
    const readOwner = currentNetworkReadOwnerValue();
    const isCurrent = () => request.current === attempt && (!rust || (
      transport === getV2ClientScopeKey()
      && authority === currentNetworkAuthorityScope()
      && readOwner === currentNetworkReadOwnerValue()
    ));

    try {
      // Complete triage only after every requested reading is confirmed.
      // Keep the recorded round locked even if completion later fails.
      if (rust && vitalEntries.length && !recording) {
        const unconfirmed = await recordTriageVitals(vitalEntries);
        if (!isCurrent()) return;
        void invalidateChartEntryMutationQueries(client, { patientId });
        setRecording({ unconfirmed });
        if (unconfirmed.length) return;
      }
      await triagePatient.mutateAsync({
        id: entry.id,
        priority: data.priority,
        notes: data.notes || '',
        expected: rust ? { patientId, visitId: entry.visit_id } : undefined,
        isCurrent,
      });

      if (!isCurrent()) return;

      if (!rust && vitalEntries.length > 0) {
        try {
          await createChartEntries.mutateAsync(vitalEntries);
          if (isCurrent()) toast.success('Vitals recorded in Chronicle');
        } catch {
          if (isCurrent()) toast.error('Triage saved, but vitals could not be recorded in Chronicle');
        }
      }

      if (!isCurrent()) return;
      reset();
      onSuccess?.();
    } catch {
      // useTriageActions owns the user-facing error toast.
    } finally {
      if (request.current === attempt) {
        if (!isCurrent()) {
          toast.error('Access changed. Review the queue and Chronicle before continuing.');
          onClose();
        }
        request.current = null;
      }
    }
  };

  useLayoutEffect(() => {
    if (recording && !isSubmitting) notice.current?.focus();
  }, [recording, isSubmitting]);

  const handleClose = () => {
    if (isSubmitting) return;
    reset();
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) handleClose(); }}>
      <TriageDialogContent
        title="Triage Assessment"
        entry={entry}
        className="sm:max-w-[min(42rem,calc(100%-2rem))]"
        footer={(
          <DialogFooter className="flex-row flex-wrap justify-end">
            <Button type="button" variant="outline" disabled={isSubmitting} onClick={handleClose}>
              {recording ? 'Close' : 'Cancel'}
            </Button>
            <Button type="submit" form={formId} disabled={isSubmitting || Boolean(recording?.unconfirmed.length)}>
              {isSubmitting ? 'Saving…' : 'Save Assessment'}
            </Button>
          </DialogFooter>
        )}
      >
        <form id={formId} onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          {entry.chief_complaint && (
            <p className="text-sm [overflow-wrap:anywhere]">Chief complaint: {entry.chief_complaint}</p>
          )}
          <div className="@container space-y-2">
            <span id="triage-priority" className="text-sm font-medium">Acuity</span>
            <RadioGroup
              aria-labelledby="triage-priority"
              value={priority}
              disabled={isSubmitting}
              onValueChange={(value) => setValue('priority', value)}
              className="grid-cols-1 gap-2 @min-[19rem]:grid-cols-[1.3fr_1fr_1fr] @min-[23rem]:grid-cols-3"
            >
              {acuities.map(({ value, label, tone }) => (
                <Label key={value} htmlFor={`${formId}-${value}`}
                  className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border px-2 hover:bg-accent has-[[aria-checked=true]]:border-current has-[[aria-checked=true]]:bg-muted has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${tone}`}>
                  <RadioGroupItem id={`${formId}-${value}`} value={value} className="shrink-0 border-current text-current" />
                  {label}
                </Label>
              ))}
            </RadioGroup>
            {errors.priority && (
              <p className="text-sm text-destructive">{errors.priority.message}</p>
            )}
          </div>

          {canRecordVitals ? <fieldset className="min-w-0 space-y-2" disabled={isSubmitting || Boolean(recording)}>
            <legend className="text-sm font-medium">Vitals</legend>
            {rust && <p className="text-sm text-muted-foreground">Entered vitals are recorded in Chronicle before the assessment is completed.</p>}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {vitalFields.filter(field => rust || !field.rustOnly).map(({ name, label, fractional }) => (
                <div key={name} className="space-y-1.5 last:col-span-2">
                  <Label htmlFor={name} className="text-xs text-muted-foreground">{label}</Label>
                  <Input
                    id={name}
                    type="number"
                    step={fractional ? '0.1' : '1'}
                    inputMode={fractional ? 'decimal' : 'numeric'}
                    aria-invalid={Boolean(errors[name])}
                    aria-describedby={errors[name] ? `${name}-error` : undefined}
                    {...register(name)}
                  />
                  {errors[name] && <p id={`${name}-error`} role="alert" className="text-xs text-destructive">{errors[name].message}</p>}
                </div>
              ))}
            </div>
          </fieldset> : (
            <p className="text-sm text-muted-foreground">Recording vitals requires clinical documentation access. You can still save acuity and notes.</p>
          )}

          {/* Triage Notes */}
          <div className="space-y-2">
            <Label htmlFor="notes">Triage Notes</Label>
            <Textarea
              id="notes"
              {...register('notes')}
              readOnly={isSubmitting}
              aria-invalid={Boolean(errors.notes)}
              aria-describedby={errors.notes ? 'triage-notes-error' : undefined}
              placeholder="Assessment notes and observations"
              rows={2}
              className="min-h-16"
            />
            {errors.notes && <p id="triage-notes-error" role="alert" className="text-sm text-destructive">{errors.notes.message}</p>}
          </div>

          {recording && !isSubmitting && (
            <div role="alert" ref={notice} tabIndex={-1} className="rounded-lg border border-destructive p-3 text-sm">
              {recording.unconfirmed.length ? (
                <p>Triage was not submitted. Chronicle could not confirm this observation round.
                  {' '}Unconfirmed readings include {recording.unconfirmed.join(', ')}. Check Chronicle before recording any missing values.</p>
              ) : (
                <p>Vitals were recorded in Chronicle. Check the queue before continuing. Saving this assessment again will only send acuity and notes.</p>
              )}
              <ChronicleIntentLink patientId={entry.patient_id} encounterId={entry.encounter_id}
                className="font-medium text-primary underline">Review Chronicle</ChronicleIntentLink>
            </div>
          )}
        </form>
      </TriageDialogContent>
    </Dialog>
  );
}
