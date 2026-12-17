import {forwardRef} from "react";
import { cn } from "@/lib/utils"
import { inputClasses } from "./field-classes"

const Input = forwardRef(({
  className,
  type,
  ...props
}, ref) => {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(inputClasses, className)}
      ref={ref}
      {...props} />
  );
})

export { Input }
