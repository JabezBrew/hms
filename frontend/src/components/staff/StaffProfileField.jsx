import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { staffRoleOptions, workspaceOptions } from './staffForm.utils';

export function StaffProfileField({ control, name, legacy = false, onChange }) {
  const options = legacy ? staffRoleOptions : workspaceOptions;
  const label = name === 'workspace_role' ? 'Workspace' : 'Staff Profile & Workspace';
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel className="text-sm font-medium text-foreground">
            {legacy ? <>User Type <span className="text-rose-500">*</span></> : label}
          </FormLabel>
          <Select
            onValueChange={(value) => {
              field.onChange(value);
              onChange?.(value);
            }}
            value={field.value}
          >
            <FormControl>
              <SelectTrigger onBlur={field.onBlur} className="w-full">
                <SelectValue placeholder={legacy ? 'Select user type' : 'Automatic'} />
              </SelectTrigger>
            </FormControl>
            <SelectContent>
              {options.map(({ value, label }) => (
                <SelectItem key={value} value={value}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!legacy && (
            <FormDescription>
              Sets the home page and menu. Access permissions stay the same.
            </FormDescription>
          )}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}
