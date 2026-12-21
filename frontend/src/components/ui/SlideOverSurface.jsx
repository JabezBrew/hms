import { forwardRef } from 'react'
import { SlideOverResizeHandle } from './SlideOverResizeHandle'
import { cn } from '@/lib/utils'
import { UI_Z_INDEX } from './zIndex'

// Shared right-hand surface for SlideOver and the Radix dialog/sheet adapters.
// The owner supplies its own focus, dismissal and portal semantics.
export const SlideOverSurface = forwardRef(function SlideOverSurface({
  as: Element = 'div', placement = 'panel', className, children, resizable = true, widthKey, ...props
}, ref) {
  const inline = placement === 'inline'
  return (
    <Element
      {...props}
      ref={ref}
      data-slide-over={placement}
      className={cn(
        'flex min-w-0 flex-col border-l border-border bg-card text-card-foreground print:hidden',
        !inline && 'fixed inset-y-0 left-auto right-0 m-0 max-h-none w-full max-w-none shadow-[var(--shadow-card)]',
        placement === 'panel' && 'h-dvh',
        className,
        !inline && (placement === 'modal' ? UI_Z_INDEX.MODAL : UI_Z_INDEX.SLIDE_OVER),
      )}
    >
      {children}
      {resizable && <SlideOverResizeHandle widthKey={widthKey} />}
    </Element>
  )
})
