import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import PatientIdentityHero from '../PatientIdentityHero'

const basePatient = {
  local_data: {
    medical_record_number: 'MRN-001',
    allergies: ['Penicillin'],
    user_details: {
      first_name: 'Ama',
      last_name: 'Mensah',
      date_of_birth: '1990-01-01',
      gender: 'female',
      phone_number: '+233555000111',
    },
  },
}

function renderHero(props = {}) {
  return render(
    <PatientIdentityHero
      patient={basePatient}
      onAddNote={vi.fn()}
      onRecordVitals={vi.fn()}
      onPrescribe={vi.fn()}
      {...props}
    />
  )
}

describe('PatientIdentityHero', () => {
  it('renders Ask Chronicle in the overflow menu and triggers the callback', async () => {
    const user = userEvent.setup()
    const onAskChronicle = vi.fn()

    renderHero({ onAskChronicle })

    await user.click(screen.getByRole('button', { name: /more actions/i }))
    await user.click(await screen.findByRole('menuitem', { name: /ask chronicle/i }))

    expect(onAskChronicle).toHaveBeenCalledTimes(1)
  })

  it('prefetches copilot resources when the Ask Chronicle action receives pointer intent', async () => {
    const user = userEvent.setup()
    const onActionIntent = vi.fn()

    renderHero({
      onAskChronicle: vi.fn(),
      onActionIntent,
    })

    await user.click(screen.getByRole('button', { name: /more actions/i }))
    await user.hover(await screen.findByRole('menuitem', { name: /ask chronicle/i }))

    expect(onActionIntent).toHaveBeenCalledWith('copilot')
  })

  it('renders Rust V2 allergy substances from Chronicle context ahead of patient-local allergies', () => {
    renderHero({
      allergies: [{
        id: 'allergy-1',
        substance: 'Latex',
        severity: 'severe',
      }],
    })

    expect(screen.getByText('Latex')).toBeInTheDocument()
    expect(screen.queryByText('Penicillin')).not.toBeInTheDocument()
  })
})

it('keeps template preview reachable from the responsive overflow menu without Add Note authority', async () => {
  const events = userEvent.setup(); const onPreviewNoteTemplate = vi.fn(); renderHero({ onPreviewNoteTemplate, onAddNote: undefined }); expect(screen.queryByRole('button', { name: 'Add Note' })).not.toBeInTheDocument(); await events.click(screen.getByRole('button', { name: /more actions/i })); await events.click(await screen.findByRole('menuitem', { name: 'Preview note template' })); expect(onPreviewNoteTemplate).toHaveBeenCalledTimes(1);
});

it('pairs critical status and allergy details with visible warning icons at the patient heading', () => {
  renderHero({
    compact: true,
    patient: { name: 'Synthetic patient', is_critical: true },
    allergies: [{ id: 'example', substance: 'Synthetic allergen', severity: 'severe', reaction: 'Rash' }],
  })
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  expect(screen.getByText('CRITICAL').querySelector('svg[aria-hidden="true"]')).toBeTruthy()
  expect(screen.getByText('Allergies:').parentElement.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
  expect(screen.getByRole('listitem')).toHaveTextContent('Synthetic allergen (severe) · Rash')
})

it('keeps the lab action directly accessible and omits print unless the compact chart grants it', async () => {
  const user = userEvent.setup()
  const onOrderLabs = vi.fn()
  renderHero({ compact: true, onOrderLabs, onScheduleFollowUp: vi.fn() })

  await user.click(screen.getByRole('button', { name: 'Order Labs' }))
  expect(onOrderLabs).toHaveBeenCalledOnce()
  await user.click(screen.getByRole('button', { name: 'More actions' }))
  expect(await screen.findByRole('menuitem', { name: 'Schedule Follow-up' })).toBeVisible()
  expect(screen.queryByRole('menuitem', { name: 'Order Labs' })).not.toBeInTheDocument()
  expect(screen.queryByRole('menuitem', { name: 'Print Summary' })).not.toBeInTheDocument()
})

it('keeps discharge behind the admission and action callback', async () => {
  const user = userEvent.setup()
  const onStartDischarge = vi.fn()
  const view = renderHero({ onStartDischarge })
  expect(screen.queryByRole('button', { name: 'Discharge' })).not.toBeInTheDocument()
  view.rerender(<PatientIdentityHero patient={basePatient} activeAdmission={{}} onStartDischarge={onStartDischarge} />)
  await user.click(screen.getByRole('button', { name: 'Discharge' }))
  expect(onStartDischarge).toHaveBeenCalledOnce()
})

it('keeps the nursing primary controls wired to their own workflows and hides MAR without an admission', async () => {
  const events = userEvent.setup()
  const controls = {
    onRecordVitals: vi.fn(),
    onViewTreatmentSheet: vi.fn(),
    onAddNote: vi.fn(),
    onRecordFluids: vi.fn(),
  }
  const hero = activeAdmission => (
    <PatientIdentityHero compact nursingFirst activeAdmission={activeAdmission} patient={basePatient} {...controls} />
  )
  const view = render(hero({ id: 'synthetic-admission' }))
  const buttons = screen.getAllByRole('button')
  expect(buttons.map(button => button.textContent)).toEqual(['Record Vitals', 'MAR / Treatment Sheet', 'Add Note', 'Fluids'])
  expect(buttons[0]).toHaveClass('bg-primary')
  for (const [index, action] of Object.values(controls).entries()) {
    await events.click(buttons[index])
    expect(action).toHaveBeenCalledOnce()
  }
  view.rerender(hero(null))
  expect(screen.queryByRole('button', { name: 'MAR / Treatment Sheet' })).not.toBeInTheDocument()
})
