import { cn } from '@/lib/utils'
import { LoadingSpinner } from '@/components/ui/loading-spinner'
import { Skeleton } from '@/components/ui/skeleton'

function LoadingSkeleton({ rows = 4 }) {
  return (
    <div aria-hidden="true" className="flex flex-col gap-6">
      <LoadingSpinner className="h-6 w-12 text-primary" />
      <Skeleton className="h-10 w-full max-w-64" />
      <div className="flex flex-col gap-3 sm:flex-row">
        <Skeleton className="h-10 w-full max-w-md" />
        <Skeleton className="h-10 w-32" />
      </div>
      <div className="flex flex-col gap-3">
        {Array.from({ length: rows }).map((_, index) => (
          <Skeleton key={index} className="h-16 rounded-lg" />
        ))}
      </div>
    </div>
  )
}

// Boot needs only the loading state, before the rest of the workspace loads.
export function PageLoader({ rows = 6, title, className, fullHeight = true, children }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn('min-w-0 bg-transparent p-4 sm:p-6', fullHeight && 'min-h-[calc(100svh-12rem)]', className)}
    >
      <p className="sr-only">{title || 'Loading'}</p>
      {children || <LoadingSkeleton rows={rows} />}
    </div>
  )
}
