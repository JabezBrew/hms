import { describe, it, expect, vi } from 'vitest'
import { featureRoutes } from './featureRoutes'
import { ROUTE_LAYOUTS, requiredFeaturesForRoute, validateRoutes } from './routeTypes'


describe('featureRoutes', () => {
  it('declares roles and layout for each route', () => {
    featureRoutes.forEach((route) => {
      expect(route.path).toBeTruthy()
      expect(route.component).toBeTruthy()
      expect(route.layout).toBeTruthy()
      expect(route.roles).not.toBeUndefined()
      expect(route).not.toHaveProperty('sidebar')
    })
  })

  it('passes strict route metadata validation', () => {
    expect(() => validateRoutes(featureRoutes, { source: 'featureRoutes' })).not.toThrow()
  })

  it('fails closed for tier-controlled routes without feature metadata', () => {
    expect(() => validateRoutes([
      {
        path: '/laboratory/orders',
        component: () => null,
        roles: null,
        layout: ROUTE_LAYOUTS.APP,
      },
    ])).toThrow(/must declare feature laboratory/)
  })

  it('fails closed for cross-feature routes missing supplemental feature metadata', () => {
    expect(() => validateRoutes([
      {
        path: '/billing/discharges',
        component: () => null,
        roles: null,
        features: ['billing'],
        layout: ROUTE_LAYOUTS.APP,
      },
    ])).toThrow(/must declare feature discharge_workflows/)
  })

  it('fails closed for non-prefix tier-controlled routes without feature metadata', () => {
    expect(() => validateRoutes([
      {
        path: '/dashboards/inpatient',
        component: () => null,
        roles: null,
        layout: ROUTE_LAYOUTS.BARE,
      },
    ])).toThrow(/must declare feature inpatient_admissions/)
  })

  it('fails closed for ward board routes without feature metadata', () => {
    expect(() => validateRoutes([
      {
        path: '/ward-board',
        component: () => null,
        roles: null,
        layout: ROUTE_LAYOUTS.APP,
      },
    ])).toThrow(/must declare features .*ward_task_board.*patient_chronicle.*wards.*inpatient_admissions.*nursing_workflows/)
  })

  it('reports required feature metadata for controlled route prefixes', () => {
    expect(requiredFeaturesForRoute('/patients/create')).toEqual(['patient_registration'])
    expect(requiredFeaturesForRoute('/patients/:id/profile')).toEqual(['patient_registration'])
    expect(requiredFeaturesForRoute('/patients/:id/chronicle')).toEqual(['patient_chronicle'])
    expect(requiredFeaturesForRoute('/care-areas/outpatient')).toEqual(['outpatient_encounters'])
    expect(requiredFeaturesForRoute('/care-areas/emergency')).toEqual(['emergency_encounters'])
    expect(requiredFeaturesForRoute('/care-areas/inpatient')).toEqual(
      expect.arrayContaining([
        'ward_task_board',
        'patient_chronicle',
        'wards',
        'inpatient_admissions',
        'nursing_workflows',
      ])
    )
    expect(requiredFeaturesForRoute('/encounters/new')).toEqual(['outpatient_encounters'])
    expect(requiredFeaturesForRoute('/billing/nhis/mappings')).toEqual(
      expect.arrayContaining(['billing', 'insurance_claims'])
    )
    expect(requiredFeaturesForRoute('/ward-board')).toEqual(
      expect.arrayContaining([
        'ward_task_board',
        'patient_chronicle',
        'wards',
        'inpatient_admissions',
        'nursing_workflows',
      ])
    )
    expect(requiredFeaturesForRoute('/wards/:wardId/board')).toEqual(
      expect.arrayContaining([
        'ward_task_board',
        'patient_chronicle',
        'wards',
        'inpatient_admissions',
        'nursing_workflows',
      ])
    )
  })

  it.each([
    ['/patients/:id/profile', 'patient_registration'],
    ['/encounters/new-route', 'outpatient_encounters'],
    ['/inventory/new-route', 'inventory'],
    ['/laboratory/new-route', 'laboratory'],
    ['/pharmacy/new-route', 'pharmacy'],
    ['/referrals/new-route', 'referrals'],
    ['/clinical-notes/new-route', 'clinical_notes'],
  ])('fails closed for ungated controlled route %s', (path, missingFeature) => {
    expect(() => validateRoutes([
      {
        path,
        component: () => null,
        roles: null,
        layout: ROUTE_LAYOUTS.APP,
      },
    ])).toThrow(new RegExp(`must declare feature ${missingFeature}`))
  })

  it('declares expected features for cross-feature and subfeature routes', () => {
    const routesByPath = new Map(featureRoutes.map((route) => [route.path, route]))

    expect(routesByPath.get('/patients')?.features).toEqual(
      expect.arrayContaining(['patient_registration'])
    )
    expect(routesByPath.get('/my-work')?.roles).toEqual(
      expect.arrayContaining(['doctor', 'nurse'])
    )
    expect(routesByPath.get('/my-work').roles).not.toContain('admin')
    expect(routesByPath.get('/care-areas/outpatient')?.features).toEqual(
      expect.arrayContaining(['outpatient_encounters'])
    )
    expect(routesByPath.get('/care-areas/inpatient')?.features).toEqual(
      expect.arrayContaining([
        'ward_task_board',
        'patient_chronicle',
        'wards',
        'inpatient_admissions',
        'nursing_workflows',
      ])
    )
    expect(routesByPath.get('/care-areas/emergency')?.features).toEqual(
      expect.arrayContaining(['emergency_encounters'])
    )
    expect(routesByPath.get('/care-areas/emergency')?.roles).toEqual(
      expect.arrayContaining(['inpatient_doctor'])
    )
    expect(routesByPath.get('/patients/create')?.features).toEqual(
      expect.arrayContaining(['patient_registration'])
    )
    expect(routesByPath.get('/patients/create')?.features).not.toContain('patient_chronicle')
    expect(routesByPath.get('/patients/:id/profile')?.features).toEqual(
      expect.arrayContaining(['patient_registration'])
    )
    expect(routesByPath.get('/patients/:id/profile')?.features).not.toContain('patient_chronicle')
    expect(routesByPath.get('/patients/:id/chronicle')?.features).toEqual(
      expect.arrayContaining(['patient_chronicle'])
    )
    expect(routesByPath.get('/patients/:id/chronicle/print')?.roles).toEqual(
      expect.arrayContaining(['admin', 'doctor', 'nurse'])
    )
    expect(routesByPath.get('/encounters/new')?.features).toEqual(
      expect.arrayContaining(['outpatient_encounters'])
    )
    expect(routesByPath.get('/appointments/new')?.features).toEqual(
      expect.arrayContaining(['appointments'])
    )
    expect(routesByPath.get('/encounters/:id/clinical-notes')?.features).toEqual(
      expect.arrayContaining(['clinical_notes', 'outpatient_encounters'])
    )
    expect(routesByPath.get('/billing/admissions')?.features).toEqual(
      expect.arrayContaining(['billing', 'inpatient_admissions'])
    )
    expect(routesByPath.get('/billing/discharges')?.features).toEqual(
      expect.arrayContaining(['billing', 'discharge_workflows'])
    )
    expect(routesByPath.get('/billing/claims')?.features).toEqual(
      expect.arrayContaining(['billing', 'insurance_claims'])
    )
    expect(routesByPath.has('/nursing/admissions')).toBe(false)
    expect(routesByPath.has('/nursing/discharges')).toBe(false)
    expect(routesByPath.has('/dashboards/nurse')).toBe(false)
    expect(routesByPath.get('/admin/audit-logs')?.features).toEqual(
      expect.arrayContaining(['audit'])
    )
    expect(routesByPath.get('/system/ops')?.roles).toEqual([])
    expect(routesByPath.get('/system/ops')?.capabilities).toEqual(['system.ops.view'])
    for (const path of ['/charts/templates', '/charts/builder', '/charts/builder/:id']) {
      expect(routesByPath.has(path)).toBe(false)
    }
    if (routesByPath.has('/ward-board')) {
      expect(routesByPath.get('/ward-board')?.features).toEqual(
        expect.arrayContaining([
          'ward_task_board',
          'patient_chronicle',
          'wards',
          'inpatient_admissions',
          'nursing_workflows',
        ])
      )
      expect(routesByPath.get('/ward-board')?.features).not.toContain('discharge_workflows')
    }
    if (routesByPath.has('/wards/:wardId/board')) {
      expect(routesByPath.get('/wards/:wardId/board')?.features).toEqual(
        expect.arrayContaining([
          'ward_task_board',
          'patient_chronicle',
          'wards',
          'inpatient_admissions',
          'nursing_workflows',
        ])
      )
    }
    expect(routesByPath.has('/workflows/ward-round')).toBe(false)
    expect(routesByPath.has('/workflows/discharge')).toBe(false)
    expect(routesByPath.has('/admin/organization/leadership-roles')).toBe(false)
    expect(routesByPath.has('/dashboard/doctor')).toBe(false)
    expect(routesByPath.has('/dashboard/provider')).toBe(false)
    expect(routesByPath.has('/patients/:id/ward-round')).toBe(false)
  })

  it('validates capabilities metadata when present', () => {
    expect(() => validateRoutes([
      {
        path: '/admin/example',
        component: () => null,
        roles: [],
        capabilities: 'admin.roster.manage',
        layout: ROUTE_LAYOUTS.APP,
      },
    ])).toThrow(/capabilities must be an array/)
  })

  it('uses the combined pharmacy or inventory permission gate only for the V2 transfer list', async () => {
    const runtime = window.__HMS_RUNTIME_CONFIG__
    try {
      window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
      vi.resetModules()
      const { featureRoutes: rustRoutes } = await import('./featureRoutes')
      const transfer = rustRoutes.find(route => route.path === '/inventory/transfers')
      expect(transfer.roles).toEqual([])
      expect(transfer.capabilities).toEqual([
        'inventory.view', 'inventory.manage', 'pharmacy.dispense', 'controlled_substance.manage',
      ])
      expect(transfer.features).toEqual([])
      expect(requiredFeaturesForRoute(transfer.path)).toEqual([])
      expect(requiredFeaturesForRoute('/inventory/transfers/new')).toEqual(['inventory'])
      expect(requiredFeaturesForRoute('/inventory/items')).toEqual(['inventory'])
      expect(() => validateRoutes(rustRoutes)).not.toThrow()
      window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' }
      expect(requiredFeaturesForRoute(transfer.path)).toEqual(['inventory'])
    } finally {
      window.__HMS_RUNTIME_CONFIG__ = runtime
      vi.resetModules()
    }
  })

  it.each([
    '/nursing/fluid-balance/:patientId',
    '/vitals/:patientId',
    '/mar/:id',
    '/clinical-notes/:patientId',
    '/medications/:patient_id/history',
  ])('rejects standalone clinical patient-data route %s outside Patient Chronicle', (path) => {
    expect(() => validateRoutes([
      {
        path,
        component: () => null,
        roles: ['nurse'],
        features: ['nursing_workflows', 'clinical_notes'],
        layout: ROUTE_LAYOUTS.APP,
      },
    ])).toThrow(/violates Patient Chronicle placement/)
  })
})
