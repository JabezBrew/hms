import { expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'

import PatientChronicleCard from '../PatientChronicleCard'

it('labels critical status, allergies and flagged readings without relying on color or trend arrows', () => {
  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <PatientChronicleCard patient={{
        id: 'synthetic',
        is_critical: true,
        allergies: ['Synthetic allergen'],
        latest_vitals: { spo2: 0, spo2_status: 'critical' },
      }} />
    </MemoryRouter>,
  )

  for (const label of ['CRITICAL', 'Allergies', 'Critical']) {
    const warning = screen.getByText(label)
    expect(warning).toBeVisible()
    expect(warning.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
  }
  expect(screen.getByText('0%')).toBeVisible()
})

it('offers named pin and remove controls without requiring pointer hover', async () => {
  const user = userEvent.setup()
  const onTogglePin = vi.fn()
  const onRemoveFromMyPatients = vi.fn()
  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <PatientChronicleCard
        patient={{ id: 'synthetic', _listEntryId: 'entry' }}
        showMyPatientsActions
        isInMyPatients
        onTogglePin={onTogglePin}
        onRemoveFromMyPatients={onRemoveFromMyPatients}
      />
    </MemoryRouter>,
  )

  await user.tab()
  await user.tab()
  expect(screen.getByRole('button', { name: 'Pin patient' })).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(onTogglePin).toHaveBeenCalledWith('entry')
  await user.tab()
  expect(screen.getByRole('button', { name: 'Remove from My Patients' })).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(onRemoveFromMyPatients).toHaveBeenCalledWith('synthetic')
})
