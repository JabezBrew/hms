import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import FacilityRequiredPanel from '../FacilityRequiredPanel'

it('keeps the dashboard unavailable without asking staff to pick a facility', () => {
  render(<FacilityRequiredPanel />)
  expect(screen.getByRole('alert')).toHaveTextContent('Facility unavailable')
  expect(screen.getByRole('alert')).toHaveTextContent('Sign in again')
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
})
