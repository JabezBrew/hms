import { cn } from '@/lib/utils'

export function PageShell({ children, className, ...props }) {
  return (
    <div data-page-shell className={cn('min-w-0 w-full bg-transparent', className)} {...props}>
      {children}
    </div>
  )
}
