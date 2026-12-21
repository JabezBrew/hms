"use client"


import { forwardRef, useContext } from "react"
import * as PopoverPrimitive from "@radix-ui/react-popover"

import { usePortalVisible } from "@/contexts/PortalVisibility"
import { cn } from "@/lib/utils"
import { ModalLayer, UI_Z_INDEX } from "@/components/ui/zIndex"

const Popover = forwardRef(function Popover({
  ...props
}, ref) {
  return <PopoverPrimitive.Root data-slot="popover" ref={ref} {...props} />;
})

const PopoverTrigger = forwardRef(function PopoverTrigger({
  ...props
}, ref) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" ref={ref} {...props} />;
})

const PopoverContent = forwardRef(function PopoverContent({
  className,
  align = "center",
  sideOffset = 4,
  ...props
}, ref) {
  const inModal = useContext(ModalLayer)
  if (!usePortalVisible()) return null;
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          "bg-popover text-popover-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 w-72 origin-(--radix-popover-content-transform-origin) rounded-md border p-4 shadow-md outline-hidden",
          className,
          inModal ? UI_Z_INDEX.MODAL : UI_Z_INDEX.POPOVER_OVERLAY
        )}
        ref={ref}
        {...props} />
    </PopoverPrimitive.Portal>
  );
})

const PopoverAnchor = forwardRef(function PopoverAnchor({
  ...props
}, ref) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" ref={ref} {...props} />;
})

export { Popover, PopoverTrigger, PopoverContent, PopoverAnchor }
