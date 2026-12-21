import X from 'lucide-react/dist/esm/icons/x.js';
import { useId } from 'react';
import Activity from 'lucide-react/dist/esm/icons/activity.js';
import Thermometer from 'lucide-react/dist/esm/icons/thermometer.js';
import Heart from 'lucide-react/dist/esm/icons/heart.js';
import Wind from 'lucide-react/dist/esm/icons/wind.js';
import Droplets from 'lucide-react/dist/esm/icons/droplets.js';
import AlertCircle from 'lucide-react/dist/esm/icons/circle-alert.js';
import Check from 'lucide-react/dist/esm/icons/check.js';
import { cn } from '@/lib/utils';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

const PAIN_LEVELS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

const NORMAL_RANGES = [
  ['Temp:', '36.1-37.2°C'],
  ['HR:', '60-100 bpm'],
  ['BP:', '90-120/60-80 mmHg'],
  ['RR:', '12-20 /min'],
  ['SpO2:', '95-100%'],
  ['Pain:', '0 (none)'],
];

function VitalNumberField({
  icon: Icon,
  label,
  value,
  error,
  onChange,
  placeholder,
  unit,
  step,
}) {
  const inputId = useId();
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={inputId} className="flex items-center gap-1.5 text-sm font-medium text-foreground">
        <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        {label}
      </Label>
      <div className="relative">
        <Input
          id={inputId}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${inputId}-error` : undefined}
          type="number"
          step={step}
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className={cn(
            unit ? 'font-mono pr-16' : 'font-mono',
            error && 'border-destructive',
          )}
        />
        {unit && (
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground font-mono text-sm">
            {unit}
          </span>
        )}
      </div>
      {error && <p id={`${inputId}-error`} className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

function BloodPressureField({ formData, errors, onChange }) {
  const groupId = useId();
  return (
    <fieldset className="col-span-full grid min-w-0 grid-cols-2 gap-3">
      <legend className="mb-1 flex items-center gap-1.5 text-sm font-medium">
        <Activity aria-hidden="true" className="size-4 text-muted-foreground" />
        Blood Pressure <span className="text-xs text-muted-foreground">(mmHg)</span>
      </legend>
      {['systolic', 'diastolic'].map((part) => {
        const name = `blood_pressure_${part}`;
        const id = `${groupId}-${part}`;
        return (
          <div key={name} className="min-w-0 space-y-1">
            <Label htmlFor={id} className="text-xs text-muted-foreground">
              {part === 'systolic' ? 'Systolic' : 'Diastolic'}
              <span className="sr-only"> blood pressure</span>
            </Label>
            <Input
              id={id}
              type="number"
              placeholder={part === 'systolic' ? '120' : '80'}
              value={formData[name]}
              onChange={(event) => onChange(name, event.target.value)}
              aria-invalid={Boolean(errors[name])}
              aria-describedby={errors[name] ? `${id}-error` : undefined}
              className={cn('font-mono', errors[name] && 'border-destructive')}
            />
            {errors[name] && <p id={`${id}-error`} className="text-xs text-destructive">{errors[name]}</p>}
          </div>
        );
      })}
    </fieldset>
  );
}

function PainScaleField({ value, error, onChange }) {
  return (
    <div className="col-span-full space-y-1.5">
      <Label className="flex items-center gap-1.5 text-sm font-medium text-foreground">
        Pain Level (0-10)
      </Label>
      <div className="flex flex-wrap items-center gap-1">
        {PAIN_LEVELS.map((level) => (
          <button
            key={level}
            aria-pressed={value === level.toString()}
            type="button"
            onClick={() => onChange('pain_level', level.toString())}
            className={cn(
              'size-9 rounded-lg font-mono text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring',
              value === level.toString()
                ? level <= 3
                  ? 'bg-emerald-500 text-white'
                  : level <= 6
                    ? 'bg-amber-500 text-white'
                    : 'bg-red-500 text-white'
                : 'bg-muted hover:bg-muted/80 text-muted-foreground',
            )}
          >
            {level}
          </button>
        ))}
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

export function VitalsSlideOverHeader({ patientName, patientCode, onClose, isPending }) {
  return (
    <header className="flex items-center justify-between gap-2 px-4 py-3 sm:px-5 border-b border-border bg-card">
      <div className="flex min-w-0 items-center gap-3">
        <div className="hidden shrink-0 rounded-lg bg-primary/10 p-2 sm:block">
          <Activity className="size-5 text-primary" />
        </div>
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h2 className="font-display text-xl text-foreground">
            Record Vital Signs
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {patientName}{patientCode ? ` · ${patientCode}` : null}
          </p>
        </div>
      </div>

      <Button
        variant="outline"
        size="sm"
        onClick={onClose}
        disabled={isPending}
      >
        <X className="size-4 mr-1.5" />
        Close
      </Button>
    </header>
  );
}

export function VitalsAlerts({ criticalWarnings, generalError }) {
  return (
    <>
      {criticalWarnings.length > 0 && (
        <div className="px-6 pt-4">
          <Alert variant="destructive">
            <AlertCircle className="size-4" />
            <AlertDescription>
              <span className="font-semibold">Critical Values Detected:</span>
              <ul className="list-disc list-inside mt-1">
                {criticalWarnings.map((warning) => (
                  <li key={warning} className="text-sm">{warning}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        </div>
      )}

      {generalError && (
        <div className="px-6 pt-4">
          <Alert variant="destructive">
            <AlertCircle className="size-4" />
            <AlertDescription>{generalError}</AlertDescription>
          </Alert>
        </div>
      )}
    </>
  );
}

export function VitalsFormContent({ formData, errors, onChange, supportsPainLevel = true, disabled = false }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 chronicle-scrollbar">
      <fieldset disabled={disabled} className="grid min-w-0 grid-cols-1 gap-4 min-[480px]:grid-cols-2">
        <VitalNumberField
          icon={Thermometer}
          label="Temperature"
          value={formData.temperature}
          error={errors.temperature}
          onChange={(value) => onChange('temperature', value)}
          placeholder="36.5"
          step="0.1"
          unit="°C"
        />
        <VitalNumberField
          icon={Heart}
          label="Heart Rate"
          value={formData.heart_rate}
          error={errors.heart_rate}
          onChange={(value) => onChange('heart_rate', value)}
          placeholder="72"
          unit="bpm"
        />
        <BloodPressureField formData={formData} errors={errors} onChange={onChange} />
        <VitalNumberField
          icon={Wind}
          label="Respiratory Rate"
          value={formData.respiratory_rate}
          error={errors.respiratory_rate}
          onChange={(value) => onChange('respiratory_rate', value)}
          placeholder="16"
          unit="/min"
        />
        <VitalNumberField
          icon={Droplets}
          label="Oxygen Saturation (SpO2)"
          value={formData.oxygen_saturation}
          error={errors.oxygen_saturation}
          onChange={(value) => onChange('oxygen_saturation', value)}
          placeholder="98"
          unit="%"
        />
        {supportsPainLevel ? <PainScaleField value={formData.pain_level} error={errors.pain_level} onChange={onChange} /> : null}
      </fieldset>

      <VitalsNormalRanges supportsPainLevel={supportsPainLevel} />
    </div>
  );
}

function VitalsNormalRanges({ supportsPainLevel }) {
  return (
    <div className="mt-5 border-t pt-3">
      <h3 className="mb-2 text-sm font-medium">
        Normal Ranges
      </h3>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-2 text-xs tabular-nums">
        {NORMAL_RANGES.filter(([label]) => supportsPainLevel || label !== 'Pain:').map(([label, value]) => (
          <div key={label}>
            <span className="text-muted-foreground">{label}</span> {value}
          </div>
        ))}
      </div>
    </div>
  );
}

export function VitalsSlideOverFooter({ isPending, isUnconfirmed, onCancel, onSubmit, renderMobileContextDock }) {
  return (
    <footer className="px-4 py-3 sm:px-5 border-t border-border bg-card">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {renderMobileContextDock?.()}
        <Button
          variant="outline"
          size="sm"
          onClick={onCancel}
          disabled={isPending}
        >
          Cancel
        </Button>
        <Button
          size="sm"
          onClick={onSubmit}
          disabled={isPending || isUnconfirmed}
        >
          {isPending ? (
            'Recording...'
          ) : (
            <>
              <Check className="size-3.5 mr-1.5" />
              Record Vitals
            </>
          )}
        </Button>
      </div>
    </footer>
  );
}
