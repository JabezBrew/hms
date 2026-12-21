import Briefcase from 'lucide-react/dist/esm/icons/briefcase.js';
import Building from 'lucide-react/dist/esm/icons/building.js';
import Calendar from 'lucide-react/dist/esm/icons/calendar.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';

import { DatePicker } from '@/components/ui/date-picker';
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';

import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { StaffProfileField } from '../StaffProfileField';
import { InfoItem } from './InfoItem';

export function StaffEmploymentSection({ form, isEditing, view }) {
  return (
    <section>
      <h2 className="font-heading text-base font-semibold text-foreground mb-2 flex items-center gap-2">
        <Briefcase className="size-5 text-muted-foreground" />
        Employment
      </h2>
      <div className="@container/employment p-4 rounded-xl bg-card border border-border">
        {isEditing ? (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-4">
            <FormField control={form.control} name="department" render={({ field }) => (
              <FormItem>
                <FormLabel>Department</FormLabel>
                <FormControl><Input {...field} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="position" render={({ field }) => (
              <FormItem>
                <FormLabel>Position</FormLabel>
                <FormControl><Input {...field} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />
            {isRustV2ApiMode() && <StaffProfileField control={form.control} name="workspace_role" />}
            <FormField control={form.control} name="hire_date" render={({ field }) => (
              <FormItem>
                <FormLabel>Hire Date</FormLabel>
                <FormControl>
                  <DatePicker date={field.value} onSelect={field.onChange} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )} />
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 @xs/employment:grid-cols-2 @2xl/employment:grid-cols-4">
            <InfoItem label="Department" value={view.department} icon={Building} />
            <InfoItem label="Position" value={view.position} icon={Briefcase} />
            <InfoItem label="Hire Date" value={view.hireDate} icon={Calendar} />
            <InfoItem label="Tenure" value={view.tenure} icon={Clock} />
            {isRustV2ApiMode() && <InfoItem label="Workspace" value={view.workspace} />}
          </div>
        )}
      </div>
    </section>
  );
}
