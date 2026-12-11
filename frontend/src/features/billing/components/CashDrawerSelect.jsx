import ChevronDown from 'lucide-react/dist/esm/icons/chevron-down.js';
import {
  Button,
  Label,
  ListBox,
  ListBoxItem,
  Popover,
  Select,
  SelectValue,
} from 'react-aria-components';

// BoardUI Select composition with the application’s semantic tokens.
export function CashDrawerSelect({ items, selectedId, onSelect, disabled }) {
  return (
    <Select
      className="grid gap-2"
      isDisabled={disabled}
      selectedKey={selectedId}
      onSelectionChange={onSelect}
      placeholder="Select a cash drawer"
    >
      <Label className="text-sm font-medium">Cash drawer</Label>
      <Button className="flex min-h-10 items-center justify-between gap-2 rounded-lg border border-input bg-background px-3 text-left text-sm text-foreground outline-none data-[focus-visible]:ring-2 data-[focus-visible]:ring-ring data-[disabled]:opacity-50">
        <SelectValue className="min-w-0 truncate data-[placeholder]:text-muted-foreground" />
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </Button>
      <Popover className="z-[200] max-h-64 w-[var(--trigger-width)] overflow-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-md">
        <ListBox items={items} className="outline-none">
          {({ id, label }) => (
            <ListBoxItem id={id} textValue={label} className="cursor-default rounded-lg px-2.5 py-2 text-sm outline-none data-[focused]:bg-accent data-[selected]:bg-accent data-[selected]:font-medium">
              {label}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </Select>
  );
}
