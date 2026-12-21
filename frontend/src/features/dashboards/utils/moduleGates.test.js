import { describe, expect, it } from 'vitest'

import {
  filterDashboardItemsByFeature,
  getHrefFeatureRequirements,
} from './moduleGates'

describe('dashboard module gates', () => {
  it('derives feature requirements from dashboard action links', () => {
    expect(getHrefFeatureRequirements('/referrals/inbox')).toEqual(['referrals'])
    expect(getHrefFeatureRequirements('/care-areas/outpatient')).toEqual(['outpatient_encounters'])
    expect(getHrefFeatureRequirements('/care-areas/emergency')).toEqual(['emergency_encounters'])
    expect(getHrefFeatureRequirements('/patients/find-or-register?intent=emergency')).toEqual(expect.arrayContaining(['patient_registration', 'emergency_encounters']))
    expect(getHrefFeatureRequirements('/care-areas/inpatient')).toEqual(
      expect.arrayContaining(['ward_task_board', 'patient_chronicle', 'wards'])
    )
    expect(getHrefFeatureRequirements('/encounters?tab=emergency')).toEqual(
      expect.arrayContaining(['outpatient_encounters', 'emergency_encounters'])
    )
    expect(getHrefFeatureRequirements('/encounters?tab=outpatient')).toEqual(['outpatient_encounters'])
    expect(getHrefFeatureRequirements('/patients/123?action=ward_round')).toEqual(['patient_chronicle'])
  })

  it('filters dashboard items when their module is disabled', () => {
    const enabledFeatures = {
      billing: true,
      referrals: false,
    }
    const items = [
      { label: 'Billing', href: '/billing' },
      { label: 'Referrals', href: '/referrals/inbox' },
      { label: 'Emergency encounters', href: '/encounters?tab=emergency' },
      { label: 'Always', href: '/settings' },
    ]

    expect(filterDashboardItemsByFeature(items, enabledFeatures).map((item) => item.label)).toEqual([
      'Billing',
      'Always',
    ])
  })

  it('requires the same service gates on shortcuts as their parent areas', () => {
    expect(getHrefFeatureRequirements('/ward-board?scope=all')).toEqual(getHrefFeatureRequirements('/care-areas/inpatient'))
    expect(getHrefFeatureRequirements('/wards/ward-1/board')).toEqual(getHrefFeatureRequirements('/care-areas/inpatient'))
    expect(getHrefFeatureRequirements('/clinics/clinic-1/waiting-room')).toEqual(getHrefFeatureRequirements('/care-areas/outpatient'))
  })
})
