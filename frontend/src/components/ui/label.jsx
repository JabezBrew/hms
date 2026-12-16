"use client"


import * as LabelPrimitive from "@radix-ui/react-label"

import { cn } from "@/lib/utils"
import { labelClasses } from "./field-classes"

function Label({
  className,
  ...props
}) {
  return (
    <LabelPrimitive.Root
      data-slot="label"
      className={cn(labelClasses, className)}
      {...props} />
  );
}

export { Label }
