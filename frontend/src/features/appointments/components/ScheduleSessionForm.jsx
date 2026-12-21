import Plus from 'lucide-react/dist/esm/icons/plus.js';

import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { TimePicker } from '@/components/ui/time-picker';
import { SessionCapacityHint } from './SessionCapacityHint';

import {
  ANY_SERVICE_VALUE,
  dateFromIso,
  EMPTY_SELECT_VALUE,
  isoDateFromDate,
} from '../pages/appointments/appointmentsPageUtils';

export function ScheduleSessionForm({
  template = false,
  children,
  form,
  clinics,
  services,
  servicesLoading,
  isPending,
  onField,
  onSubmit,
}) {
  const prefix = template ? 'template' : 'session';
  const dateKey = template ? 'starts_on' : 'date';
  const title = template ? 'Create Template' : 'Create Session';
  return (
    <form onSubmit={onSubmit} aria-label={title} className="@container/session min-w-0 space-y-4 rounded-xl border border-border bg-card p-4">
      <div className="grid grid-cols-1 items-end gap-3 @min-[22rem]/session:grid-cols-2 @min-[49rem]/session:grid-cols-4 [&>div]:min-w-0 [&_label]:mb-1.5">
        <div className="@min-[22rem]/session:col-span-2">
          <Label htmlFor={`${prefix}-name`}>{template ? 'Template name' : 'Session name'}</Label>
          <Input
            id={`${prefix}-name`}
            value={form.name}
            onChange={(event) => onField('name', event.target.value)}
            required
            placeholder={template ? 'OPD weekdays morning' : 'Antenatal clinic morning'}
          />
        </div>
        <div>
          <Label htmlFor={`${prefix}-clinic`}>Clinic</Label>
          <Select
            value={form.clinic_id || EMPTY_SELECT_VALUE}
            onValueChange={(value) => onField('clinic_id', value === EMPTY_SELECT_VALUE ? '' : value)}
          >
            <SelectTrigger id={`${prefix}-clinic`} className="w-full [&_[data-slot=select-value]]:truncate">
              <SelectValue placeholder="Select clinic" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={EMPTY_SELECT_VALUE}>Select clinic</SelectItem>
              {clinics.map((clinic) => (
                <SelectItem key={clinic.id} value={clinic.id}>
                  {clinic.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor={`${prefix}-service`}>Service</Label>
          <Select
            value={form.service_id || ANY_SERVICE_VALUE}
            onValueChange={(value) => onField('service_id', value === ANY_SERVICE_VALUE ? '' : value)}
            disabled={servicesLoading}
          >
            <SelectTrigger id={`${prefix}-service`} className="w-full [&_[data-slot=select-value]]:truncate">
              <SelectValue placeholder="Any service" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY_SERVICE_VALUE}>Any service</SelectItem>
              {services.map((service) => (
                <SelectItem key={service.id} value={service.id}>
                  {service.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor={`${prefix}-mode`}>Mode</Label>
          <Select value={form.mode} onValueChange={(value) => onField('mode', value)}>
            <SelectTrigger id={`${prefix}-mode`} className="w-full [&_[data-slot=select-value]]:truncate">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="capacity_block">Capacity block</SelectItem>
              <SelectItem value="fixed_slot">Fixed slots</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor={template ? 'template-starts-on' : 'session-date'}>{template ? 'Starts on' : 'Date'}</Label>
          <DatePicker
            id={template ? 'template-starts-on' : 'session-date'}
            date={dateFromIso(form[dateKey])}
            setDate={(date) => onField(dateKey, isoDateFromDate(date))}
            closeOnSelect
            placeholder="Select date"
          />
        </div>
        <div className="grid gap-3 @min-[19rem]/session:grid-cols-2 @min-[22rem]/session:col-span-2 [&>div]:min-w-0">
          <div>
            <Label htmlFor={`${prefix}-start`}>Start</Label>
            <TimePicker
              id={`${prefix}-start`}
              value={form.start_time}
              onChange={(value) => onField('start_time', value)}
            />
          </div>
          <div>
            <Label htmlFor={`${prefix}-end`}>End</Label>
            <TimePicker
              id={`${prefix}-end`}
              value={form.end_time}
              onChange={(value) => onField('end_time', value)}
            />
          </div>
        </div>
        <div>
          <Label htmlFor={`${prefix}-capacity`}>{form.mode === 'fixed_slot' ? 'Capacity per slot' : 'Block capacity'}</Label>
          <Input
            id={`${prefix}-capacity`}
            type="number"
            required
            min="1"
            value={form.capacity}
            onChange={(event) => onField('capacity', event.target.value)}
          />
        </div>
        {form.mode === 'fixed_slot' ? (
          <div>
            <Label htmlFor={`${prefix}-slot-minutes`}>Slot minutes</Label>
            <Input
              id={`${prefix}-slot-minutes`}
              type="number"
              required
              min="1"
              value={form.slot_minutes}
              onChange={(event) => onField('slot_minutes', event.target.value)}
            />
          </div>
        ) : null}
        <div className="flex min-h-10 items-center gap-2">
          <Label htmlFor={`${prefix}-overbooking`} className="mb-0! leading-snug">
            Allow overbooking
          </Label>
          <Switch
            id={`${prefix}-overbooking`}
            checked={Boolean(form.allow_overbooking)}
            onCheckedChange={(checked) => onField('allow_overbooking', checked)}
          />
        </div>
        {form.allow_overbooking ? (
          <div>
            <Label htmlFor={`${prefix}-overbook-limit`}>Overbook limit</Label>
            <Input
              id={`${prefix}-overbook-limit`}
              type="number"
              min="0"
              value={form.overbook_limit}
              onChange={(event) => onField('overbook_limit', event.target.value)}
            />
          </div>
        ) : null}
      </div>
      {children}
      <div className="flex flex-col gap-3 border-t border-border pt-3 @min-[40rem]/session:flex-row @min-[40rem]/session:items-center @min-[40rem]/session:justify-between">
        <SessionCapacityHint form={form} />
        <Button type="submit" disabled={isPending} className="shrink-0 gap-2">
          <Plus className="size-4" />
          {title}
        </Button>
      </div>
    </form>
  );
}
