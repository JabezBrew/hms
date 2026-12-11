import { TextField, Label, Input, Text, FieldError, RadioGroup, Radio } from 'react-aria-components';
import { cn } from '@/lib/utils';

// BoardUI's current labelled-field/radio guidance, using the already installed
// React Aria foundation and HMS semantic tokens. No upstream-copy claim or CSS reset.
export function DefinitionField({ label, description, error, value, onChange, disabled, required = false, ...props }) {
  return <TextField {...props} value={value} onChange={onChange} isDisabled={disabled} isRequired={required} isInvalid={Boolean(error)} validationBehavior="aria" className="flex min-w-0 flex-col gap-2">
    <Label className="text-sm font-medium">{label}{required ? ' *' : ''}</Label>
    <Input className="h-10 min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50" />
    {description && <Text slot="description" className="text-xs text-muted-foreground">{description}</Text>}
    <FieldError className="text-sm text-destructive">{error}</FieldError>
  </TextField>;
}
export function DefinitionChoice({ label, value, onChange, options, disabled, description, required = false }) {
  return <RadioGroup aria-label={label} value={value} onChange={onChange} isDisabled={disabled} isRequired={required} validationBehavior="aria" className="flex min-w-0 flex-col gap-2">
    <Label className="text-sm font-medium">{label}</Label>
    <div className="flex flex-wrap gap-2">{options.map(([key, copy]) => <Radio key={key} value={key} className={({ isSelected, isFocusVisible }) => cn('flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm text-foreground disabled:opacity-50', isSelected && 'border-primary bg-accent', isFocusVisible && 'outline-none ring-2 ring-ring')}>
      <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center rounded-full border border-input"><span className={cn('size-2 rounded-full', value === key && 'bg-primary')} /></span>{copy}
    </Radio>)}</div>
    {description && <Text slot="description" className="text-xs text-muted-foreground">{description}</Text>}
  </RadioGroup>;
}
