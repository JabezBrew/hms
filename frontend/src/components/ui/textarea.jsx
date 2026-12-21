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
        "border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring aria-invalid:ring-destructive aria-invalid:border-destructive flex field-sizing-content min-h-20 w-full rounded-[10px] border bg-card px-3 py-2 text-base shadow-[var(--shadow-control)] transition-[border-color,box-shadow,background-color] outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ring-offset-background disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground disabled:shadow-none md:text-sm",
        className
      )}
      ref={ref}
      {...props} />
  );
})

export { Textarea }
