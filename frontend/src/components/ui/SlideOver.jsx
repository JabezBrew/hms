import { useId, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import X from 'lucide-react/dist/esm/icons/x.js'
import { usePortalVisible } from '@/contexts/PortalVisibility'
import { cn } from '@/lib/utils'
import { Button } from './button'
import { Dialog, DialogOverlay, DialogPortal, DialogTitle } from './dialog'
import { ModalLayer } from './zIndex'
import { SlideOverSurface } from './SlideOverSurface'

function restoreFocus(opener) {
  if (opener?.isConnected && !opener.closest('[hidden], [inert], [aria-hidden="true"]')) {
    opener.focus({ preventScroll: true })
  }
}

// A native non-modal dialog lets Tab leave the panel to interact with the chart.
function SplitPanel({ onClose, onKeyDown, children, portal, panelRef: providedRef, ...props }) {
  const fallback = useRef(null)
  const panelRef = providedRef || fallback
  useLayoutEffect(() => {
    const panel = panelRef.current
    const opener = document.activeElement
    panel.focus({ preventScroll: true })
    return () => {
      if (panel.contains(document.activeElement)) restoreFocus(opener)
    }
  }, [panelRef])

  function handleKeyDown(event) {
    if (event.key === 'Escape' && (event.repeat || event.nativeEvent.isComposing)) return
    onKeyDown?.(event)
    // React events from portaled menus and confirmations also bubble here.
    if (!onClose || event.key !== 'Escape' || event.defaultPrevented
      || !event.currentTarget.contains(event.target)) return
    event.preventDefault()
    event.stopPropagation()
    onClose()
  }

  const panel = (
    <SlideOverSurface as="dialog" {...props} ref={panelRef} open tabIndex={-1} onKeyDown={handleKeyDown}>
      {children}
    </SlideOverSurface>
  )
  return portal ? createPortal(panel, document.body) : panel
}

export function SlideOver({
  open, onClose, title, header, children, className, bodyClassName,
  modal = false, portal = false, size = 'default', customLayout = false, panelRef, ...panelProps
}) {
  const titleId = useId()
  const opener = useRef(null)
  const visible = usePortalVisible()
  // An inline panel stays inside the hidden, inert workspace during reconnect.
  if (!open || ((modal || portal) && !visible)) return null

  const classes = cn(
    'm-0 w-full max-w-none border-0 border-l p-0',
    modal ? 'sm:w-[500px]' : size === 'wide' ? 'lg:w-1/2' : 'md:w-1/2 lg:max-w-[500px]',
    className,
  )
  // Multi-step forms supply their own header, scrolling region and footer.
  const content = customLayout ? children : (
    <>
      {header && modal && <DialogTitle className="sr-only">{title || 'Panel'}</DialogTitle>}
      {header || (
        <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-6">
          {modal ? <DialogTitle>{title || 'Panel'}</DialogTitle>
            : <h2 id={titleId} className="font-display text-xl">{title || 'Panel'}</h2>}
          <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="Close panel">
            <X aria-hidden="true" />
          </Button>
        </div>
      )}
      <div className={cn('min-h-0 flex-1 overflow-y-auto p-4', bodyClassName)}>{children}</div>
    </>
  )

  if (!modal) {
    return (
      <SplitPanel
        portal={portal}
        panelRef={panelRef}
        aria-label={header || customLayout ? title || 'Panel' : undefined}
        aria-labelledby={header || customLayout ? undefined : titleId}
        {...panelProps}
        className={classes}
        onClose={onClose}
      >
        {content}
      </SplitPanel>
    )
  }

  return (
    <Dialog open onOpenChange={next => { if (!next) onClose?.() }}>
      <DialogPortal>
        <DialogOverlay />
        <SlideOverSurface as={DialogPrimitive.Content} placement="modal"
          {...panelProps}
          aria-modal="true"
          aria-describedby={undefined}
          className={classes}
          onOpenAutoFocus={() => { opener.current = document.activeElement }}
          onCloseAutoFocus={event => {
            event.preventDefault()
            if (document.activeElement === document.body) restoreFocus(opener.current)
          }}
        >
          {customLayout && <DialogTitle className="sr-only">{title}</DialogTitle>}
          <ModalLayer.Provider value>{content}</ModalLayer.Provider>
        </SlideOverSurface>
      </DialogPortal>
    </Dialog>
  )
}
