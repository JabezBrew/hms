import { cn } from '@/lib/utils'

const SIZE_STYLES = {
  md: {
    padding: 'px-4 sm:px-6 py-4',
    title: 'text-[26px] sm:text-[30px]',
    description: 'mt-1 max-w-2xl text-sm leading-5 text-muted-foreground',
    meta: 'mb-1 text-xs font-medium tracking-[0.01em] text-muted-foreground',
  },
  lg: {
    padding: 'px-4 sm:px-6 py-4 sm:py-5',
    title: 'text-[30px] sm:text-[36px]',
    description: 'mt-1.5 max-w-2xl text-sm sm:text-[15px] leading-snug text-muted-foreground',
    meta: 'mb-1.5 text-xs font-medium tracking-[0.01em] text-muted-foreground',
  },
}

export function PageHeader({
  title,
  description,
  meta,
  actions,
  children,
  className,
  contentClassName,
  titleClassName,
  descriptionClassName,
  metaClassName,
  size = 'md',
  wrap = true,
}) {
  const styles = SIZE_STYLES[size] || SIZE_STYLES.md

  const content = (
    <div className={cn('flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-3', contentClassName)}>
      {/* Wrap actions against the actual space left by navigation and side panels. */}
      <div className="min-w-0 flex-[1_1_16rem] [overflow-wrap:anywhere]">
        {meta ? (
          <p className={cn(styles.meta, metaClassName)}>{meta}</p>
        ) : null}
        {title ? (
          <h1 className={cn('font-display font-medium text-foreground tracking-tight leading-tight break-words', styles.title, titleClassName)}>
            {title}
          </h1>
        ) : null}
        {description ? (
          <div className={cn(styles.description, descriptionClassName)}>{description}</div>
        ) : null}
        {children}
      </div>
      {actions ? (
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 [&>*]:max-w-full">
          {actions}
        </div>
      ) : null}
    </div>
  )

  if (!wrap) {
    return content
  }

  return (
    <header className={cn('bg-card border-b border-border', styles.padding, className)}>
      {content}
    </header>
  )
}
