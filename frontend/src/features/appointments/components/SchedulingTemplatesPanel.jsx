import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import { useState } from 'react';
import { toast } from 'sonner';

import {
  useCreateSchedulingTemplate,
  useGenerateSchedulingSessions,
  useSchedulingTemplates,
} from '@/features/appointments/hooks';
import { Button } from '@/components/ui/button';
import { PageState } from '@/shared/components/page/PageState';
import { todayIso } from '../pages/appointments/appointmentsPageUtils';
import { ScheduleSessionForm } from './ScheduleSessionForm';

const initialTemplateForm = () => ({
  name: '',
  clinic_id: '',
  service_id: '',
  mode: 'capacity_block',
  weekdays: [1, 2, 3, 4, 5],
  starts_on: todayIso(),
  start_time: '08:00',
  end_time: '12:00',
  capacity: 20,
  slot_minutes: 30,
  allow_overbooking: false,
  overbook_limit: 0,
});

const weekdays = [
  { value: 1, label: 'Mon', fullLabel: 'Monday' },
  { value: 2, label: 'Tue', fullLabel: 'Tuesday' },
  { value: 3, label: 'Wed', fullLabel: 'Wednesday' },
  { value: 4, label: 'Thu', fullLabel: 'Thursday' },
  { value: 5, label: 'Fri', fullLabel: 'Friday' },
  { value: 6, label: 'Sat', fullLabel: 'Saturday' },
  { value: 7, label: 'Sun', fullLabel: 'Sunday' },
];

const repeatOptions = [
  { label: 'Weekdays', days: [1, 2, 3, 4, 5] },
  { label: 'Weekends', days: [6, 7] },
  { label: 'All', days: [1, 2, 3, 4, 5, 6, 7] },
  { label: 'Clear', days: [] },
];

const weekdayLabels = new Map(weekdays.map((weekday) => [weekday.value, weekday.label]));

function datePlusDays(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

function formatWeekdays(values = []) {
  return values.map((day) => weekdayLabels.get(day) || day).join(', ');
}

function TemplateRows({ templates, isGenerating, onGenerate }) {
  if (!templates?.length) {
    return (
      <PageState
        variant="empty"
        title="No session templates"
        description="Create a recurring template to generate clinic sessions."
        fullHeight={false}
        className="min-h-0 rounded-md border border-dashed border-border bg-card/40 py-10"
      />
    );
  }

  return (
    <div className="@container/list divide-y divide-border rounded-xl border border-border bg-card">
      {templates.map((template) => (
        <div key={template.id} className="grid min-w-0 gap-3 px-4 py-3 @min-[36rem]/list:grid-cols-[minmax(0,1fr)_auto] @min-[36rem]/list:items-center">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold text-foreground wrap-anywhere">{template.name}</h3>
              <span className="text-sm text-muted-foreground">{formatWeekdays(template.weekdays)}</span>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {template.start_time?.slice(0, 5)} - {template.end_time?.slice(0, 5)} · {template.capacity}
              {template.mode === 'fixed_slot' ? ` per ${template.slot_minutes || 30} min slot` : ' per block'}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onGenerate(template.id)}
            disabled={isGenerating}
            className="gap-2"
          >
            <RefreshCw className="size-4" />
            Generate 14 days
          </Button>
        </div>
      ))}
    </div>
  );
}

function TemplateForm({
  form,
  clinics,
  services,
  servicesLoading,
  isCreating,
  onField,
  onToggleWeekday,
  onSetWeekdays,
  onSubmit,
}) {
  return (
    <ScheduleSessionForm
      template
      form={form}
      clinics={clinics}
      services={services}
      servicesLoading={servicesLoading}
      isPending={isCreating}
      onField={onField}
      onSubmit={onSubmit}
    >
      <fieldset className="min-w-0 space-y-2">
        <legend className="text-sm font-medium text-foreground">Repeat days</legend>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <div className="flex flex-wrap gap-1">
            {repeatOptions.map(({ label, days }) => (
              <Button
                key={label}
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onSetWeekdays(days)}
                className="h-8 px-2 text-sm"
              >
                {label}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap gap-1">
            {weekdays.map((weekday) => (
              <Button
                key={weekday.value}
                type="button"
                variant={form.weekdays.includes(weekday.value) ? 'default' : 'outline'}
                onClick={() => onToggleWeekday(weekday.value)}
                aria-pressed={form.weekdays.includes(weekday.value)}
                aria-label={`Repeat on ${weekday.fullLabel}`}
                className="h-9 px-2 text-sm aria-pressed:border aria-pressed:border-transparent"
              >
                {weekday.label}
              </Button>
            ))}
          </div>
        </div>
      </fieldset>
    </ScheduleSessionForm>
  );
}

export default function SchedulingTemplatesPanel({
  clinics,
  services,
  servicesLoading,
}) {
  const [templateForm, setTemplateForm] = useState(initialTemplateForm);
  const createTemplate = useCreateSchedulingTemplate();
  const generateSessions = useGenerateSchedulingSessions();
  const { data: templates = [], isLoading: templatesLoading } = useSchedulingTemplates({
    limit: 50,
  });

  const handleTemplateField = (field, value) => {
    setTemplateForm((current) => ({ ...current, [field]: value }));
  };

  const handleTemplateWeekday = (weekday) => {
    setTemplateForm((current) => {
      const nextWeekdays = current.weekdays.includes(weekday)
        ? current.weekdays.filter((value) => value !== weekday)
        : [...current.weekdays, weekday].sort((left, right) => left - right);
      return { ...current, weekdays: nextWeekdays };
    });
  };

  const handleSetTemplateWeekdays = (weekdays) => {
    setTemplateForm((current) => ({ ...current, weekdays }));
  };

  const handleCreateTemplate = async (event) => {
    event.preventDefault();
    if (!templateForm.name.trim()) {
      toast.error('Template name is required');
      return;
    }
    if (!templateForm.clinic_id) {
      toast.error('Clinic is required');
      return;
    }
    if (!templateForm.weekdays.length) {
      toast.error('At least one repeat day is required');
      return;
    }

    try {
      await createTemplate.mutateAsync(templateForm);
      toast.success('Template created');
      setTemplateForm(initialTemplateForm());
    } catch (error) {
      toast.error('Template was not created', {
        description: error.message || 'Please check the template details.',
      });
    }
  };

  const handleGenerateTemplate = async (templateId) => {
    try {
      const result = await generateSessions.mutateAsync({
        template_id: templateId,
        start_date: todayIso(),
        end_date: datePlusDays(13),
      });
      toast.success('Sessions generated', {
        description: `${result.generated_count || 0} created, ${result.skipped_count || 0} already existed.`,
      });
    } catch (error) {
      toast.error('Sessions were not generated', {
        description: error.message || 'Please check the template.',
      });
    }
  };

  return (
    <div className="space-y-4">
      <TemplateForm
        form={templateForm}
        clinics={clinics}
        services={services}
        servicesLoading={servicesLoading}
        isCreating={createTemplate.isPending}
        onField={handleTemplateField}
        onToggleWeekday={handleTemplateWeekday}
        onSetWeekdays={handleSetTemplateWeekdays}
        onSubmit={handleCreateTemplate}
      />

      {templatesLoading ? (
        <PageState variant="loading" fullHeight={false} className="min-h-0 rounded-md border border-border" />
      ) : (
        <TemplateRows
          templates={templates}
          isGenerating={generateSessions.isPending}
          onGenerate={handleGenerateTemplate}
        />
      )}
    </div>
  );
}
