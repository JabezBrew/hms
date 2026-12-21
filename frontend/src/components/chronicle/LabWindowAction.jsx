import { useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';

export function LabWindowAction({ className, label, trigger, title, description, size, children }) {
  const [open, setOpen] = useState(false);
  const button = useRef(null);
  return (
    <>
      <button type="button" ref={button} className={className} aria-label={label}
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        {trigger}
      </button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent className={size === 'table' ? 'lab-compare-dialog' : 'max-h-[85dvh] overflow-y-auto'}
            onCloseAutoFocus={event => {
              event.preventDefault();
              button.current?.focus({ preventScroll: true });
            }}>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description || trigger}</DialogDescription>
            {children}
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
