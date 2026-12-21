"use client"

import XIcon from 'lucide-react/dist/esm/icons/x.js';
import { createContext, forwardRef, useContext, useId } from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"

import { usePortalVisible } from "@/contexts/PortalVisibility"
import { cn } from "@/lib/utils"

import { ModalLayer, UI_Z_INDEX } from "./zIndex"
import { SlideOverSurface } from "./SlideOverSurface"
import { modalOverlay, modalSurface, modalTitle } from "./modal-styles"

const SplitDialog = createContext(false)

const Dialog = forwardRef(({ split = false, modal = true, ...props }, ref) => {
  return (
    <SplitDialog.Provider value={split}>
      <DialogPrimitive.Root data-slot="dialog" {...props} modal={!split && modal} ref={ref} />
    </SplitDialog.Provider>
  );
});
Dialog.displayName = "Dialog";

const DialogTrigger = forwardRef((props, ref) => {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} ref={ref} />;
});
DialogTrigger.displayName = "DialogTrigger";

const DialogPortal = forwardRef((props, ref) => {
  if (!usePortalVisible()) return null;
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} ref={ref} />;
});
DialogPortal.displayName = "DialogPortal";

const DialogClose = forwardRef((props, ref) => {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} ref={ref} />;
});
DialogClose.displayName = "DialogClose";

const DialogOverlay = forwardRef(({ className, ...props }, ref) => {
  return (
      <DialogPrimitive.Overlay
          data-slot="dialog-overlay"
          className={cn(modalOverlay, className, UI_Z_INDEX.MODAL)}
          {...props}
          ref={ref} />
  );
});
DialogOverlay.displayName = "DialogOverlay";

// Radix cycles Tab even in non-modal dialogs. Use the same content element
// but let native tab order cross the split, including Shift+Tab to the chart.
const SplitSurface = forwardRef(function SplitSurface({ onPanelKeyDown, onKeyDown, ...props }, ref) {
  return (
    <div {...props} ref={ref} onKeyDown={event => {
      onPanelKeyDown?.(event)
      if (event.key !== "Tab") onKeyDown?.(event)
    }} />
  )
})

const DialogContent = forwardRef(({
  className, overlayClassName, children, widthKey, onInteractOutside, onEscapeKeyDown, onKeyDown, ...props
}, ref) => {
  const split = useContext(SplitDialog)
  const splitId = useId()
  const content = (
    <ModalLayer.Provider value={!split}>
      {children}
      <DialogPrimitive.Close
        data-slot="dialog-close"
        className="absolute top-3 right-3 flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card focus:outline-hidden disabled:pointer-events-none">
        <XIcon className="size-4" aria-hidden="true" />
        <span className="sr-only">Close</span>
      </DialogPrimitive.Close>
    </ModalLayer.Provider>
  )
  return (
    <DialogPortal>
      {!split && <DialogOverlay className={overlayClassName} />}
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          split ? "gap-4 p-6" : modalSurface,
          className,
          split ? UI_Z_INDEX.SLIDE_OVER : UI_Z_INDEX.MODAL
        )}
        {...props}
        asChild={split}
        onKeyDown={split ? undefined : onKeyDown}
        data-chronicle-split={split ? splitId : undefined}
        aria-modal={split ? undefined : props["aria-modal"]}
        onEscapeKeyDown={event => {
          // Radix listens on document. An Escape in the adjacent chart belongs to it.
          if (split && (event.repeat || event.isComposing ||
            event.target.closest?.('[data-chronicle-split]')?.dataset.chronicleSplit !== splitId)) {
            event.preventDefault()
            return
          }
          onEscapeKeyDown?.(event)
        }}
        onInteractOutside={event => {
          onInteractOutside?.(event)
          // Cancel Radix dismissal only. The adjacent chart still gets the interaction.
          if (split) event.preventDefault()
        }}
        ref={ref}>
        {split ? <SlideOverSurface as={SplitSurface} widthKey={widthKey} onPanelKeyDown={onKeyDown}>{content}</SlideOverSurface> : content}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
});
DialogContent.displayName = "DialogContent";

const DialogHeader = forwardRef(({ className, ...props }, ref) => {
  return (
      <div
          data-slot="dialog-header"
          className={cn("flex flex-col gap-2 pr-8 text-center sm:text-left", className)}
          {...props}
          ref={ref} />
  );
});
DialogHeader.displayName = "DialogHeader";

const DialogFooter = forwardRef(({ className, ...props }, ref) => {
  return (
      <div
          data-slot="dialog-footer"
          className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
          {...props}
          ref={ref} />
  );
});
DialogFooter.displayName = "DialogFooter";

const DialogTitle = forwardRef(({ className, ...props }, ref) => {
  return (
      <DialogPrimitive.Title
          data-slot="dialog-title"
          className={cn(modalTitle, className)}
          {...props}
          ref={ref} />
  );
});
DialogTitle.displayName = "DialogTitle";

const DialogDescription = forwardRef(({ className, ...props }, ref) => {
  return (
      <DialogPrimitive.Description
          data-slot="dialog-description"
          className={cn("text-muted-foreground text-sm", className)}
          {...props}
          ref={ref} />
  );
});
DialogDescription.displayName = "DialogDescription";

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  SplitSurface,
}
