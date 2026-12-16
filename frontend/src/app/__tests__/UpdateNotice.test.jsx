import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import UpdateNotice from '../UpdateNotice'

it('allows staff to defer an update and only reloads by explicit choice', () => {
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  try {
    const first = render(<UpdateNotice />)
    expect(screen.getByRole('status')).toHaveTextContent('Save your work')
    fireEvent.click(screen.getByRole('button', { name: 'Later' }))
    expect(screen.queryByRole('status')).toBeNull()
    expect(reload).not.toHaveBeenCalled()
    first.unmount()
    render(<UpdateNotice />)
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(reload).toHaveBeenCalledTimes(1)
  } finally {
    vi.unstubAllGlobals()
  }
})
