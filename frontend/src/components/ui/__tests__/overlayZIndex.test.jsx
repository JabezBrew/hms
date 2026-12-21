import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../dialog'
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger, AlertDialogCancel } from '../alert-dialog'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '../sheet'
import { SlideOver } from '../SlideOver'
import { Tooltip, TooltipTrigger, TooltipContent } from '../tooltip'
import { TimePicker } from '../time-picker'
import { SearchBar } from '../search-bar'
import { UI_Z_INDEX } from '../zIndex'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../select'
import { Popover, PopoverContent, PopoverTrigger } from '../popover'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../dropdown-menu'

describe('UI overlay z-index hierarchy', () => {
  it('stacks popover overlays strictly above slide-over panels', () => {
    const parseZ = (cls) => Number.parseInt(cls.replace(/[^0-9]/g, ''), 10)
    expect(parseZ(UI_Z_INDEX.POPOVER_OVERLAY)).toBeGreaterThan(parseZ(UI_Z_INDEX.SLIDE_OVER))
    expect(parseZ(UI_Z_INDEX.MODAL)).toBeGreaterThan(parseZ(UI_Z_INDEX.POPOVER_OVERLAY))
    expect(parseZ(UI_Z_INDEX.TOAST)).toBeGreaterThan(parseZ(UI_Z_INDEX.MODAL))
  })

  it('defaults SelectContent to z-[200] so slide-over selects are never hidden', () => {
    render(
      <Select defaultOpen value="a">
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="a">Option A</SelectItem>
        </SelectContent>
      </Select>
    )
    const content = document.querySelector('[data-slot="select-content"]')
    expect(content).toBeTruthy()
    expect(content).toHaveClass(UI_Z_INDEX.POPOVER_OVERLAY)
  })

  it('defaults PopoverContent to z-[200]', () => {
    render(
      <Popover defaultOpen>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent>Inside popover</PopoverContent>
      </Popover>
    )
    const content = document.querySelector('[data-slot="popover-content"]')
    expect(content).toBeTruthy()
    expect(content).toHaveClass(UI_Z_INDEX.POPOVER_OVERLAY)
  })

  it('defaults DropdownMenuContent to z-[200]', () => {
    render(
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Item</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    )
    const content = document.querySelector('[data-slot="dropdown-menu-content"]')
    expect(content).toBeTruthy()
    expect(content).toHaveClass(UI_Z_INDEX.POPOVER_OVERLAY)
  })

  it.each([
    ['dialog', <Dialog open><DialogContent><DialogTitle>Review</DialogTitle><DialogDescription>Review details</DialogDescription></DialogContent></Dialog>],
    ['alert-dialog', <AlertDialog open><AlertDialogContent><AlertDialogTitle>Confirm</AlertDialogTitle><AlertDialogDescription>Check details</AlertDialogDescription><AlertDialogCancel>Cancel</AlertDialogCancel></AlertDialogContent></AlertDialog>],
    ['sheet', <Sheet open><SheetContent><SheetTitle>Details</SheetTitle><SheetDescription>Review details</SheetDescription></SheetContent></Sheet>],
  ])('keeps both %s portal elements on the same modal layer', (slot, element) => {
    render(element)
    const overlay = document.querySelector(`[data-slot="${slot}-overlay"]`)
    const content = document.querySelector(`[data-slot="${slot}-content"]`)
    expect(overlay).toHaveClass(UI_Z_INDEX.MODAL, 'bg-foreground/30', 'backdrop-blur-[2px]')
    expect(content).toHaveClass(UI_Z_INDEX.MODAL)
    if (slot === 'sheet') expect(content).toHaveAttribute('data-slide-over', 'modal')
    if (slot !== 'sheet') {
      expect(content).toHaveClass('bg-card', 'border-border', 'rounded-[20px]', 'shadow-[var(--shadow-card)]')
      expect(screen.getByRole('heading')).toHaveClass('font-display')
    }
    if (slot === 'dialog') expect(screen.getByRole('button', { name: 'Close' })).toHaveClass('size-9')
  })

  it('keeps the shared SlideOver below menus', () => {
    render(<SlideOver open title="Review" />)
    expect(screen.getByRole('dialog', { name: 'Review' })).toHaveClass(UI_Z_INDEX.SLIDE_OVER)
  })

  it('keeps the chart interactive while a split dialog stays open', async () => {
    const user = userEvent.setup()
    render(<>
      <label>Search chart<input /></label>
      <Dialog split defaultOpen>
        <DialogContent aria-modal="true">
          <DialogTitle>Document</DialogTitle>
          <DialogDescription>Active draft</DialogDescription>
          <input aria-label="Draft" />
        </DialogContent>
      </Dialog>
    </>)
    const panel = screen.getByRole('dialog')
    expect(panel).toHaveClass(UI_Z_INDEX.SLIDE_OVER)
    expect(panel).toHaveAttribute('data-chronicle-split')
    expect(panel).toHaveAttribute('data-slide-over', 'panel')
    expect(panel).not.toHaveAttribute('aria-modal')
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull()
    await user.type(screen.getByLabelText('Draft'), 'Review')
    await user.tab({ shift: true })
    expect(screen.getByLabelText('Search chart')).toHaveFocus()
    await user.tab()
    expect(screen.getByLabelText('Draft')).toHaveFocus()
    await user.type(screen.getByLabelText('Search chart'), 'Trend')
    await user.keyboard('{Escape}')
    expect(screen.getByLabelText('Search chart')).toHaveFocus()
    expect(screen.getByLabelText('Search chart')).toHaveValue('Trend')
    expect(screen.getByLabelText('Draft')).toHaveValue('Review')
  })

  it('returns focus one layer at a time from a confirmation above a split workspace', async () => {
    const user = userEvent.setup()
    render(<Dialog split>
      <DialogTrigger>Open panel</DialogTrigger>
      <DialogContent>
        <DialogTitle>Review</DialogTitle>
        <DialogDescription>Check details</DialogDescription>
        <AlertDialog>
          <AlertDialogTrigger>Review change</AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogTitle>Confirm</AlertDialogTitle>
            <AlertDialogDescription>Check the change</AlertDialogDescription>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>)
    const opener = screen.getByRole('button', { name: 'Open panel' })
    await user.click(opener)
    const review = screen.getByRole('button', { name: 'Review change' })
    await user.click(review)
    expect(screen.getByRole('alertdialog')).toHaveClass(UI_Z_INDEX.MODAL)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(review).toHaveFocus())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it.each([true, false])('keeps a time picker and nested selects on their parent layer (modal %s)', async modal => {
    const user = userEvent.setup()
    const control = <TimePicker />
    render(modal ? <Dialog defaultOpen><DialogContent>
      <DialogTitle>Schedule</DialogTitle><DialogDescription>Choose a time</DialogDescription>
      {control}
    </DialogContent></Dialog> : control)
    const layer = modal ? UI_Z_INDEX.MODAL : UI_Z_INDEX.POPOVER_OVERLAY
    const trigger = screen.getByRole('button', { name: 'Select time' })
    await user.click(trigger)
    expect(document.querySelector('[data-slot="popover-content"]')).toHaveClass(layer)
    const hours = screen.getByRole('combobox', { name: 'Hours' })
    hours.focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('listbox')).toHaveClass(layer)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(hours).toHaveFocus())
    expect(screen.queryByRole('listbox')).toBeNull()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('keeps tooltip content above a modal', () => {
    render(<Dialog open><DialogContent>
      <DialogTitle>Review</DialogTitle><DialogDescription>Check details</DialogDescription>
      <Tooltip open><TooltipTrigger>Help</TooltipTrigger><TooltipContent>Hint</TooltipContent></Tooltip>
    </DialogContent></Dialog>)
    expect(document.querySelector('[data-slot="tooltip-content"]')).toHaveClass(UI_Z_INDEX.MODAL)
  })

  it('keeps search results below confirmations and toasts', async () => {
    render(<SearchBar aria-label="Find item" options={[{ value: 'test', label: 'Test item' }]} />)
    fireEvent.change(screen.getByLabelText('Find item'), { target: { value: 'Test' } })
    await screen.findByRole('option', { name: 'Test item' })
    expect(document.querySelector('[data-slot="popover-content"]')).toHaveClass(UI_Z_INDEX.POPOVER_OVERLAY)
  })
})
