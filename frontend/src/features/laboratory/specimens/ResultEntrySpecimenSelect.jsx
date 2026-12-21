import ChevronDown from 'lucide-react/dist/esm/icons/chevron-down.js';
import { Button, Label, ListBox, ListBoxItem, Popover, Select, SelectValue } from 'react-aria-components';
import { useState } from 'react';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function specimenLabel(specimen) {
  const collected = Date.parse(specimen.collected_at);
  return [
    specimen.specimen_type,
    specimen.status === 'received' && 'Received',
    Number.isFinite(collected) && `Collected ${dateTime.format(collected)}`,
    `ID ${specimen.id}`,
  ].filter(Boolean).join(' · ');
}

export function ResultEntrySpecimenSelect({ specimens, specimen, showSelect, onSelect, disabled }) {
  const [portalContainer, setPortalContainer] = useState(null);
  if (!specimens.length) return <p role="status" className="text-sm text-muted-foreground">No specimen is available for result entry.</p>;
  if (!showSelect) return (
    <p className="[overflow-wrap:anywhere] text-sm">
      <span className="font-medium">Specimen</span> {specimenLabel(specimen)}
    </p>
  );

  return (
    <div ref={setPortalContainer}><Select
      className="grid min-w-0 gap-2"
      isDisabled={disabled}
      selectedKey={specimen?.id ?? null}
      onSelectionChange={onSelect}
      placeholder="Select a specimen"
    >
      <Label className="text-sm font-medium">Specimen</Label>
      <Button className="flex min-w-0 min-h-10 items-center justify-between gap-2 rounded-lg border border-input bg-background px-3 text-left text-sm text-foreground outline-none data-[focus-visible]:ring-2 data-[focus-visible]:ring-ring data-[disabled]:opacity-50">
        <SelectValue className="min-w-0 [overflow-wrap:anywhere] data-[placeholder]:text-muted-foreground" />
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </Button>
      <Popover isNonModal UNSTABLE_portalContainer={portalContainer ?? undefined} className="z-[200] max-h-64 w-[var(--trigger-width)] overflow-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-md">
        <ListBox items={specimens} className="outline-none">
          {(candidate) => {
            const label = specimenLabel(candidate);
            return <ListBoxItem id={candidate.id} textValue={label} className="cursor-default [overflow-wrap:anywhere] rounded-lg px-2.5 py-2 text-sm outline-none data-[focused]:bg-accent data-[selected]:bg-accent data-[selected]:font-medium">{label}</ListBoxItem>;
          }}
        </ListBox>
      </Popover>
    </Select></div>
  );
}
