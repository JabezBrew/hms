import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../dialog'
import { SearchBar } from '../search-bar'
import { TimePicker } from '../time-picker'

function ScheduleDialog({ children }) {
  return (
    <Dialog defaultOpen>
      <DialogContent>
        <DialogTitle>Schedule</DialogTitle>
        <DialogDescription>Choose a session.</DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  )
}

it('dismisses the time list, picker and parent dialog one at a time without changing the time', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(<ScheduleDialog><TimePicker onChange={onChange} /></ScheduleDialog>)
  const trigger = screen.getByRole('button', { name: 'Select time' })
  await user.click(trigger)
  const hours = screen.getByRole('combobox', { name: 'Hours' })
  await waitFor(() => expect(hours).toHaveFocus())
  await user.keyboard('{ArrowDown}')
  expect(await screen.findByRole('listbox')).toBeInTheDocument()

  await user.keyboard('{Escape}')
  await waitFor(() => expect(hours).toHaveFocus())
  expect(screen.queryByRole('listbox')).toBeNull()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(trigger).toHaveFocus())
  expect(screen.queryByRole('dialog', { name: 'Choose time' })).toBeNull()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(onChange).not.toHaveBeenCalled()
})

it('keeps the query and input focus after dismissing only the suggestions', async () => {
  const user = userEvent.setup()
  render(<ScheduleDialog><SearchBar aria-label="Session" /></ScheduleDialog>)
  const input = screen.getByRole('textbox', { name: 'Session' })
  await user.type(input, 'Morning')
  expect(screen.getByRole('dialog', { name: 'Search results' })).toBeInTheDocument()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Search results' })).toBeNull()
  expect(input).toHaveValue('Morning')
  expect(input).toHaveFocus()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
})
