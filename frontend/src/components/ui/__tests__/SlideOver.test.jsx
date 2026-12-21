import { createRef, useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { safeStorage } from '@/lib/safe-storage'
import { SlideOverWidthKey, SlideOverWidthOwner } from '../slideOverWidth'
import { PortalVisibility } from '@/contexts/PortalVisibility'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../dialog'
import { Popover, PopoverContent, PopoverTrigger } from '../popover'
import { SlideOver } from '../SlideOver'
import { SlideOverColumn } from '../slideOverColumn'

function Fixture({ modal, portal }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>Open work</button>
      <SlideOver open={open} title="Work" onClose={() => setOpen(false)} modal={modal} portal={portal}>
        <Popover>
          <PopoverTrigger>View details</PopoverTrigger>
          <PopoverContent><button>History</button></PopoverContent>
        </Popover>
        <Dialog>
          <DialogTrigger>Review</DialogTrigger>
          <DialogContent>
            <DialogTitle>Confirm change</DialogTitle>
            <DialogDescription>Review before saving</DialogDescription>
          </DialogContent>
        </Dialog>
      </SlideOver>
      <input aria-label="Search chart" />
    </>
  )
}

describe('SlideOver', () => {
  it('restores separate widths by workflow, respects the screen and clears only the reset width', () => {
    const desktop = { matches: true }
    const media = vi.spyOn(window, 'matchMedia').mockReturnValue(desktop)
    const view = (key, title) => (
      <SlideOverWidthOwner.Provider value="owner">
        <SlideOverWidthKey.Provider value={key}>
          <SlideOver open={!!key} title={title} />
        </SlideOverWidthKey.Provider>
      </SlideOverWidthOwner.Provider>
    )
    const panel = () => screen.getByRole('dialog')
    const handle = () => screen.getByRole('separator', { name: 'Resize panel' })
    try {
      const { rerender } = render(view('note', 'First chart'))
      panel().getBoundingClientRect = () => ({ width: 440 })
      fireEvent.keyDown(handle(), { key: 'ArrowLeft' })
      expect(safeStorage.getJSON('panel_width_owner:note')).toBe(456)
      rerender(view('labs', 'First chart'))
      expect(panel().style.width).toBe('')
      fireEvent.keyDown(handle(), { key: 'Home' })
      rerender(view(null))
      desktop.matches = false
      rerender(view('note', 'Another chart'))
      expect(panel().style.width).toBe('')
      desktop.matches = true
      fireEvent.resize(window)
      expect(panel().style.width).toBe('456px')
      fireEvent.keyDown(handle(), { key: 'Enter' })
      expect(safeStorage.get('panel_width_owner:note')).toBeNull()
      rerender(view('labs', 'Another chart'))
      expect(panel().style.width).toBe('320px')
      fireEvent.doubleClick(handle())
      expect(safeStorage.get('panel_width_owner:labs')).toBeNull()
    } finally {
      media.mockRestore()
    }
  })

  it('ignores bad geometry and retains an explicit preference in memory when storage is blocked', () => {
    const media = vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true })
    safeStorage.setJSON('panel_width_owner:wardDetail', { width: 555 })
    const write = vi.spyOn(safeStorage, 'setJSON').mockReturnValue(false)
    try {
      const view = open => (
        <SlideOverWidthOwner.Provider value="owner">
          <SlideOver widthKey="wardDetail" open={open} title="Selected bed" />
        </SlideOverWidthOwner.Provider>
      )
      const { rerender } = render(view(true))
      const handle = () => screen.getByRole('separator', { name: 'Resize panel' })
      expect(screen.getByRole('dialog').style.width).toBe('')
      fireEvent.keyDown(handle(), { key: 'Home' })
      expect(write).toHaveBeenCalledExactlyOnceWith('panel_width_owner:wardDetail', 320)
      rerender(view(false))
      rerender(view(true))
      expect(screen.getByRole('dialog').style.width).toBe('320px')
      fireEvent.doubleClick(handle())
    } finally {
      write.mockRestore()
      media.mockRestore()
    }
  })

  it.each([false, true])('resizes the reserved column and restores it on close (portal=%s)', async portal => {
    const column = createRef()
    const view = open => (
      <div>
        <div ref={column}>
          <SlideOverColumn.Provider value={column}>
            <SlideOver open={open} portal={portal} title="Work"><input aria-label="Draft" /></SlideOver>
          </SlideOverColumn.Provider>
        </div>
      </div>
    )
    const media = vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true })
    try {
      const { rerender } = render(view(true))
      const handle = await screen.findByRole('separator', { name: 'Resize panel' })
      const panel = screen.getByRole('dialog')
      const input = screen.getByLabelText('Draft')
      panel.getBoundingClientRect = () => ({ width: parseFloat(column.current.style.width) || 400 })
      input.focus()
      fireEvent.keyDown(handle, { key: 'ArrowLeft' })
      expect(column.current.style.width).toBe('416px')
      expect(panel.style.width).toBe(portal ? '416px' : '')
      expect(handle).toHaveAttribute('aria-valuenow', '416')
      expect(input).toHaveFocus()
      fireEvent.keyDown(handle, { key: 'Home' })
      expect(column.current.style.width).toBe('320px')
      fireEvent.keyDown(handle, { key: 'End' })
      expect(column.current.style.width).toBe(window.innerWidth - 360 + 'px')
      fireEvent.doubleClick(handle)
      expect(column.current.style.width).toBe('')
      fireEvent.keyDown(handle, { key: 'ArrowRight' })
      expect(column.current.style.width).toBe('384px')
      rerender(view(false))
      expect(column.current.style.width).toBe('')
    } finally {
      media.mockRestore()
    }
  })

  it('uses the shared surface for a custom workflow and lets its controller own Escape', () => {
    const panelRef = createRef()
    const { rerender } = render(
      <SlideOver open customLayout panelRef={panelRef} size="wide" title="Order" data-chronicle-split="">
        <input aria-label="Draft order" />
      </SlideOver>
    )
    const panel = screen.getByRole('dialog', { name: 'Order' })
    expect(panelRef.current).toBe(panel)
    expect(panel).toHaveAttribute('data-slide-over', 'panel')
    expect(panel).toHaveClass('lg:w-1/2')
    expect(panel).toHaveAttribute('data-chronicle-split')
    fireEvent.keyDown(screen.getByLabelText('Draft order'), { key: 'Escape' })
    expect(panel).toBeVisible()
    rerender(<SlideOver open={false} title="Order" panelRef={panelRef} />)
    expect(panelRef.current).toBeNull()
  })

  it('allows keyboard and pointer interaction with the chart without dismissing or locking it', async () => {
    const user = userEvent.setup()
    const originalOverflow = document.body.style.overflow
    render(<Fixture />)
    const trigger = screen.getByText('Open work')
    const search = screen.getByLabelText('Search chart')
    await user.click(trigger)
    const panel = screen.getByRole('dialog', { name: 'Work' })
    expect(panel).toHaveFocus()
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull()
    expect(document.body.style.overflow).toBe(originalOverflow)
    expect(document.body).not.toHaveAttribute('data-scroll-locked')
    await user.click(screen.getByText('Review'))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByText('Review')).toHaveFocus())
    await user.tab()
    expect(screen.getByRole('separator', { name: 'Resize panel' })).toHaveFocus()
    await user.tab()
    expect(search).toHaveFocus()
    await user.type(search, 'sample{Escape}')
    expect(search).toHaveValue('sample')
    expect(panel).toBeVisible()
    await user.click(screen.getByLabelText('Close panel'))
    expect(trigger).toHaveFocus()
    expect(document.body.style.overflow).toBe(originalOverflow)
  })

  it.each([false, true])('dismisses a nested popover before the panel (portal=%s)', async portal => {
    const user = userEvent.setup()
    render(<Fixture portal={portal} />)
    const trigger = screen.getByText('Open work')
    await user.click(trigger)
    const details = screen.getByText('View details')
    await user.click(details)
    expect(screen.getByText('History')).toBeVisible()
    await user.keyboard('{Escape}')
    expect(screen.queryByText('History')).toBeNull()
    await waitFor(() => expect(details).toHaveFocus())
    fireEvent.keyDown(details, { key: 'Escape', repeat: true })
    expect(screen.getByRole('dialog', { name: 'Work' })).toBeVisible()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger).toHaveFocus()
  })

  it('retains inline form state and removes external portals during access checks', async () => {
    const user = userEvent.setup()
    const view = visible => (
      <PortalVisibility.Provider value={visible}>
        <div hidden={!visible}>
          <SlideOver open title="Work"><input aria-label="Draft" /></SlideOver>
          <SlideOver open portal title="Details" />
        </div>
      </PortalVisibility.Provider>
    )
    const { rerender } = render(view(true))
    await user.type(screen.getByLabelText('Draft'), 'sample')
    rerender(view(false))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText('Details')).toBeNull()
    rerender(view(true))
    expect(screen.getByLabelText('Draft')).toHaveValue('sample')
  })

  it('opts into a blocking modal with trapped focus and restores the opener on close', async () => {
    const user = userEvent.setup()
    render(<Fixture modal />)
    const trigger = screen.getByText('Open work')
    await user.click(trigger)
    expect(screen.getByRole('dialog', { name: 'Work' })).toHaveAttribute('aria-modal', 'true')
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByLabelText('Close panel')).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByRole('separator', { name: 'Resize panel' })).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByText('Review')).toHaveFocus()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull()
    expect(document.body).not.toHaveAttribute('data-scroll-locked')
  })
})
