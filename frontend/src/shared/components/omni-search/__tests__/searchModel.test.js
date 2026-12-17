import { afterEach, describe, expect, it } from 'vitest'
import { findPages, indexPages } from '../localSearch'
import { availablePages } from '../pageIndex'
import { recordResults } from '../recordResults'
import { parseQuery, recordScopes, searchScopes } from '../searchScopes'

const admin = { id: 'operator', role: 'admin', adminAccess: { capabilities: ['inventory.view'] } }
const features = {
  wards: true, inpatient_admissions: true, nursing_workflows: true, patient_chronicle: true,
  ward_task_board: true, laboratory: true, patient_registration: true, inventory: true,
  appointments: true, pharmacy: true, billing: true, outpatient_encounters: true,
}
const index = indexPages(availablePages(admin, features))
const paths = (query, pagesOnly = false) => findPages(index, query, pagesOnly).map(page => page.path)

describe('Omni navigation ranking', () => {
  it.each([
    ['ward board', '/ward-board'],
    ['board ward', '/ward-board'],
    ['wb', '/ward-board'],
    ['lab results', '/laboratory/results'],
    ['results lab', '/laboratory/results'],
    ['lab reslts', '/laboratory/results'],
    ['stock', '/inventory/items'],
    ['dispense', '/pharmacy/dispensing'],
    ['security', '/settings/security'],
    ['book appointment', '/appointments/create'],
    ['setings', '/settings'],
    ['po', '/inventory/purchase-orders'],
    ['invoices', '/billing/invoices'],
    ['beds', '/wards'],
    ['register patient', '/patients/create'],
    ['inventory suppliers', '/inventory/suppliers'],
    ['sÉttInGs', '/settings'],
    ['ward baord', '/ward-board'],
    ['lab res', '/laboratory/results'],
    ['opd', '/care-areas/outpatient'],
    ['inbox', '/inbox'],
  ])('ranks %s first', (query, path) => {
    expect(paths(query)[0]).toBe(path)
    expect(paths(query, true)[0]).toBe(path)
  })

  it('requires every word and deduplicates aliases and action destinations', () => {
    expect(paths('ward xyzxyz')).toEqual([])
    expect(paths('new appointment')).toEqual(['/appointments/create'])
    expect(paths('security')).not.toContain('/settings')
    expect(paths('')).toEqual([])
    const browse = paths('', true)
    expect(browse.length).toBeGreaterThan(8)
    expect(browse.some(path => /[:*?]/.test(path))).toBe(false)
    expect(new Set(browse).size).toBe(browse.length)
  })

  it('applies role, capability and feature restrictions before ranking', () => {
    const doctor = { id: 'operator', role: 'doctor' }
    const allowed = availablePages(doctor, { ...features, laboratory: false }).map(page => page.path)
    expect(allowed).not.toContain('/laboratory/results')
    expect(allowed).not.toContain('/inventory/suppliers')
    expect(allowed).not.toContain('/staff')
    expect(allowed).not.toContain('/patients/create')
    const withGrant = { ...doctor, adminAccess: { capabilities: ['admin.staff.view'] } }
    expect(availablePages(withGrant, {}).some(page => page.path === '/staff')).toBe(true)
  })

  const runtime = window.__HMS_RUNTIME_CONFIG__
  afterEach(() => { window.__HMS_RUNTIME_CONFIG__ = runtime })

  it('admits only the clinician’s available queues, including for emergency shortcuts', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    const user = {
      role: 'nurse',
      adminAccess: { capabilities: ['appointment.view', 'patient.demographics.view'] },
      accessContext: { features: ['appointments', 'nursing'], patient_visibility: ['demographics'] },
    }
    const available = (emergency = true) => availablePages(user, { ...features, emergency_encounters: emergency })
      .map(page => page.path).filter(path => path.startsWith('/care-areas/') || path === '/triage')
    expect(available()).toEqual(['/care-areas/outpatient'])
    user.adminAccess.capabilities.push('nursing.task.manage')
    expect(available()).toEqual(['/care-areas/outpatient'])
    user.accessContext.features = ['appointments', 'emergency']
    expect(available()).toEqual(expect.arrayContaining(['/care-areas/emergency', '/triage']))
    expect(available(false)).toEqual(['/care-areas/outpatient'])
    user.accessContext.patient_visibility = []
    expect(available()).toEqual([])
  })

  it('checks Rust appointment read and create access separately', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    const user = {
      ...admin,
      adminAccess: { capabilities: ['appointment.view', 'patient.demographics.view'] },
      accessContext: { features: ['appointments'], patient_visibility: ['demographics'] },
    }
    const available = () => availablePages(user, features).map(page => page.path)
    expect(available()).toContain('/appointments')
    expect(available()).not.toContain('/appointments/create')
    user.adminAccess.capabilities.push('appointment.manage')
    expect(available()).toContain('/appointments/create')
  })
})

describe('Omni record targeting', () => {
  const clinical = { role: 'doctor', isAdmin: false, isClinical: true }
  it.each(recordScopes)('supports a typed prefix for $id without changing the term', ({ id, prefix }) => {
    const parsed = parseQuery('  ' + prefix.toUpperCase() + '  Ab-20 ', { isAdmin: true })
    expect(parsed.types).toEqual([id])
    expect(parsed.effectiveQuery).toBe('Ab-20')
  })

  it.each(['ward round Ab', 'wardround: Ab', 'Ward   Round Ab'])('keeps the retired shortcut as ordinary search text (%s)', query => {
    expect(parseQuery(query, clinical)).toMatchObject({ mode: 'all', effectiveQuery: query, patientAction: undefined })
    expect(searchScopes(clinical).some(scope => scope.id === 'ward_round')).toBe(false)
  })

  it('keeps general searches intact and respects restricted commands', () => {
    expect(parseQuery('lab results', clinical).mode).toBe('all')
    expect(parseQuery('unrecognized: Ab', clinical).effectiveQuery).toBe('unrecognized: Ab')
    expect(parseQuery('rx Ab', {}).mode).toBe('all')
    expect(parseQuery('@ Ab', clinical).staffDisabled).toBe(true)
    expect(searchScopes(clinical).some(scope => scope.id === 'staff')).toBe(false)
  })

  it.each([
    ['vitals', 'vitals'], ['fluids', 'fluid_balance'],
    ['mar', 'mar'], ['note', 'add_note'], ['rx', 'add_prescription'], ['consult', 'consultation'],
  ])('targets the existing patient workspace for %s', (prefix, action) => {
    const parsed = parseQuery(prefix + ' Ab-20', clinical)
    expect(parsed.types).toEqual(['patients'])
    expect(parsed.effectiveQuery).toBe('Ab-20')
    const groups = { patients: [{ id: 'test', route_path: '/patients/test?tab=summary#section' }] }
    expect(recordResults(groups, parsed, clinical)[0].rows[0].href)
      .toBe('/patients/test?tab=summary&action=' + action + '#section')
  })

  it('ranks only usable groups and preserves server order, route and type restrictions', () => {
    const groups = {
      wards: [{ id: 'a', score: 40 }],
      laboratory: [{ id: 'b', route_path: '/laboratory/results', score: 110 },
        { id: 'c', route_path: '/laboratory/orders', score: 110 }],
      billing: [{ id: 'd', route_path: '/\\external.test', score: 150 }],
      staff: [{ id: 'e', score: 200 }],
    }
    const results = value => recordResults(groups, parseQuery(value, clinical), clinical)
    expect(results('ab').map(group => group.id)).toEqual(['laboratory', 'wards'])
    expect(results('ab')[0].rows.map(row => row.href)).toEqual(['/laboratory/results', '/laboratory/orders'])
    expect(results('ward: ab').map(group => group.id)).toEqual(['wards'])
    expect(results('billing: ab')).toEqual([])
  })
})
