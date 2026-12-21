import { useRef } from 'react';
import ChevronDown from 'lucide-react/dist/esm/icons/chevron-down.js';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export function SmartNoteEditor() {
  const textareaRef = useRef(null);
  const inserted = useRef(false);

  function appendHeading(heading) {
    const field = textareaRef.current;
    if (!field) return;
    inserted.current = true;
    field.setRangeText(`${field.value ? '\n\n' : ''}${heading}\n`, field.value.length, field.value.length, 'end');
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor="encounter-note" className="text-sm font-medium">Note draft</label>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm">
              Add section <ChevronDown className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            onCloseAutoFocus={(event) => {
              if (!inserted.current) return;
              event.preventDefault();
              inserted.current = false;
              textareaRef.current?.focus();
            }}
          >
            <DropdownMenuItem onSelect={() => appendHeading('History of present illness')}>
              History of present illness
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => appendHeading('Assessment and plan')}>
              Assessment and plan
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Textarea
        id="encounter-note"
        ref={textareaRef}
        autoComplete="off"
        placeholder="Draft a clinical note…"
        className="min-h-[40vh] resize-y bg-card p-4 text-base leading-relaxed"
      />
    </div>
  );
}
