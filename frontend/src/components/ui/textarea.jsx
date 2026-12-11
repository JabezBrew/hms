import {forwardRef} from "react";
import { cn } from "@/lib/utils"

const Textarea = forwardRef(({
  className,
  ...props
}, ref) => {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/30 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:bg-input/25 flex field-sizing-content min-h-20 w-full rounded-[10px] border bg-card px-3 py-2 text-base shadow-[var(--shadow-control)] transition-[border-color,box-shadow,background-color] outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
        className
      )}
      ref={ref}
      {...props} />
  );
})

export { Textarea }
