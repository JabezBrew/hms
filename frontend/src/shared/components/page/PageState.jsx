import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js'
import Search from 'lucide-react/dist/esm/icons/search.js'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { PageLoader } from './PageLoader'

export { PageLoader }

const DEFAULT_TITLES = {
  error: 'Something went wrong',
  empty: 'No results',
}

export function PageState({
  variant,
  title,
  description,
  action,
  icon: Icon,
  className,
  fullHeight = true,
  children,
}) {
  if (!variant) {
    return null
  }

  if (variant === 'loading') {
    return (
      <PageLoader title={title} className={className} fullHeight={fullHeight} rows={4}>
        {children}
      </PageLoader>
    )
  }

  const ResolvedIcon = Icon || (variant === 'error' ? AlertTriangle : Search)
  const resolvedTitle = title || DEFAULT_TITLES[variant]

  return (
    <div
      role={variant === 'error' ? 'alert' : undefined}
      className={cn(
        'min-w-0 bg-transparent px-4 py-6 sm:px-6 sm:py-8 flex items-center justify-center',
        fullHeight && 'min-h-[calc(100svh-12rem)]',
        className,
      )}
    >
      <div className="flex min-w-0 w-full max-w-md flex-col items-center gap-3 text-center [overflow-wrap:anywhere]">
        <div className="flex size-12 items-center justify-center rounded-[14px] border border-border bg-muted/60">
          {ResolvedIcon ? <ResolvedIcon aria-hidden="true" className="size-5 text-muted-foreground" /> : null}
        </div>
        <div>
          <h2 className="font-heading text-lg font-semibold text-foreground">{resolvedTitle}</h2>
          {description ? (
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {children}
        {action ? (
          <div className="flex max-w-full flex-wrap items-center justify-center gap-2">
            {typeof action === 'function' ? (
              <Button onClick={action}>
                Retry
              </Button>
            ) : (
              action
            )}
          </div>
        ) : null}
      </div>
    </div>
  )
}
