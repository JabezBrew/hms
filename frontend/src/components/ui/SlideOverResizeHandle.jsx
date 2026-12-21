import { useContext, useLayoutEffect, useRef } from 'react'
import { SlideOverColumn } from './slideOverColumn'
import { MIN_WIDTH, readPanelWidth, savePanelWidth, SlideOverWidthKey, SlideOverWidthOwner } from './slideOverWidth'

const MIN_WORKSPACE = 360

function bindResize(handle, columnRef, key) {
  const panel = handle.parentElement
  const column = columnRef?.current
  const layout = column?.parentElement || (panel.dataset.slideOver === 'inline' ? panel.parentElement : null)
  // Inline drafts use a display:contents wrapper. Detached dialogs need both
  // their own width and the space reserved for them in the page.
  const reserve = column && panel.dataset.slideOver === 'panel'
  const targets = reserve ? (column.contains(panel) ? [column] : [column, panel]) : [panel]
  const defaults = targets.map(node => ({ width: node.style.width, maxWidth: node.style.maxWidth }))
  const desktop = window.matchMedia('(min-width: 48rem)')
  let requested = readPanelWidth(key)
  let resized = false
  let maximum
  let drag

  function reset() {
    if (!resized) return
    targets.forEach((node, index) => Object.assign(node.style, defaults[index]))
    resized = false
  }

  function apply(width) {
    requested = width
    if (width == null || !desktop.matches) {
      reset()
      width = panel.getBoundingClientRect().width
    } else {
      resized = true
      width = Math.max(MIN_WIDTH, Math.min(maximum, width))
      for (const node of targets) {
        node.style.width = width + 'px'
        node.style.maxWidth = 'none'
      }
    }
    handle.setAttribute('aria-valuenow', Math.round(width))
    handle.setAttribute('aria-valuetext', Math.round(width) + ' pixels wide')
  }

  function measure() {
    const space = layout?.clientWidth || document.documentElement.clientWidth || window.innerWidth
    maximum = Math.max(MIN_WIDTH, layout ? space - MIN_WORKSPACE : space)
    handle.setAttribute('aria-valuemax', maximum)
    apply(requested)
  }

  // Only an explicit user action changes the preference. A temporary viewport
  // constraint or switching to the mobile layout must leave it intact.
  function commit(width) {
    const next = width == null ? null : Math.round(Math.max(MIN_WIDTH, Math.min(maximum, width)))
    apply(next)
    savePanelWidth(key, next)
  }

  function start(event) {
    if (event.button !== 0 || drag || !desktop.matches) return
    event.preventDefault()
    handle.setPointerCapture(event.pointerId)
    drag = { id: event.pointerId, x: event.clientX, previous: requested, width: panel.getBoundingClientRect().width }
  }

  function move(event) {
    if (!drag || event.pointerId !== drag.id) return
    drag.moved = true
    apply(drag.width + drag.x - event.clientX)
  }

  function stop(event) {
    if (!drag || drag.id !== event.pointerId) return
    if (drag.moved) {
      if (event.type === 'pointerup' && desktop.matches) commit(requested)
      else apply(drag.previous)
    }
    drag = null
  }

  function keyDown(event) {
    const step = event.shiftKey ? 64 : 16
    const width = panel.getBoundingClientRect().width
    const sizes = { ArrowLeft: width + step, ArrowRight: width - step, Home: MIN_WIDTH, End: maximum, Enter: null }
    if (!Object.hasOwn(sizes, event.key)) return
    event.preventDefault()
    event.stopPropagation()
    commit(sizes[event.key])
  }

  const events = {
    pointerdown: start, pointermove: move, lostpointercapture: stop,
    pointercancel: stop, pointerup: stop, dblclick: () => commit(null), keydown: keyDown,
  }
  for (const [name, fn] of Object.entries(events)) handle.addEventListener(name, fn)
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
  observer?.observe(layout || document.documentElement)
  observer?.observe(panel)
  window.addEventListener('resize', measure)
  measure()
  return () => {
    for (const [name, fn] of Object.entries(events)) handle.removeEventListener(name, fn)
    window.removeEventListener('resize', measure)
    observer?.disconnect()
    reset()
  }
}

export function SlideOverResizeHandle({ widthKey }) {
  const handle = useRef(null)
  const column = useContext(SlideOverColumn)
  const workspaceKey = useContext(SlideOverWidthKey)
  const owner = useContext(SlideOverWidthOwner)
  const panelKey = widthKey ?? workspaceKey
  const key = owner && panelKey ? owner + ':' + panelKey : null
  useLayoutEffect(() => {
    // React attaches an ancestor ref after its children's layout effects.
    if (!column || column.current) return bindResize(handle.current, column, key)
    let cancelled = false
    let unbind
    queueMicrotask(() => {
      if (!cancelled) unbind = bindResize(handle.current, column, key)
    })
    return () => { cancelled = true; unbind?.() }
  }, [column, key])
  return (
    <div
      ref={handle}
      role="separator"
      tabIndex={0}
      aria-label="Resize panel"
      aria-orientation="vertical"
      aria-valuemin={MIN_WIDTH}
      title="Drag or use left and right arrows to resize. Double-click or press Enter to reset."
      className="absolute inset-y-0 left-0 z-10 hidden w-2.5 touch-none select-none items-center justify-start cursor-col-resize md:flex hover:shadow-[inset_2px_0_var(--primary)] active:bg-primary/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <span className="flex h-14 w-full shrink-0 items-center pl-0.5 pointer-coarse:w-4">
        <span className="h-10 w-1 rounded-full bg-muted-foreground/50" />
      </span>
    </div>
  )
}
