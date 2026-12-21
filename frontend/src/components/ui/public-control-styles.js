import { cn } from '../../lib/utils.js'
import { buttonVariants } from './button-variants.js'
import { inputClasses, labelClasses } from './field-classes.js'

// The public controls use fixed combinations of the shared UI primitives.
// Resolve their classes once at build time so the login entry needs no merger.
export default {
  label: cn(labelClasses, 'text-sm font-medium'),
  email: cn(inputClasses, 'h-11'),
  password: cn(inputClasses, 'h-11 pr-10'),
  signIn: cn(buttonVariants({ className: 'w-full h-11 font-medium' })),
  setup: cn(buttonVariants({ variant: 'outline', className: 'w-full' })),
  recovery: cn(buttonVariants({ className: 'flex-1' })),
  recoveryOutline: cn(buttonVariants({ variant: 'outline', className: 'flex-1' })),
  verification: cn(buttonVariants({ variant: 'outline', className: 'max-w-full whitespace-normal h-auto min-h-10' })),
  dismiss: cn(buttonVariants({ variant: 'ghost', className: 'max-w-full whitespace-normal h-auto min-h-10' })),
  later: cn(buttonVariants({ size: 'sm', variant: 'ghost' })),
  reload: cn(buttonVariants({ size: 'sm' })),
}
