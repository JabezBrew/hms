import { render, screen } from '@testing-library/react'
import { MemoryRouter, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { patientRoutes } from '@/features/patients/routes'
import { adminRoutes } from '@/features/admin/routes'
import { renderRoutes } from './renderRoutes'
import { ROUTE_LAYOUTS } from './routeTypes'

vi.mock('@/components/auth/FeatureBasedRoute', () => ({
  FeatureBasedRoute: ({ children }) => children,
}))

vi.mock('@/components/auth/RoleBasedRoute', () => ({
  RoleBasedRoute: ({ children }) => children,
}))

function Destination() {
  const { pathname, search } = useLocation()
  return <div>{pathname}{search}</div>
}

function renderRoute(route) {
  return render(
    <MemoryRouter initialEntries={[route.path]}>
      <Routes>
        {renderRoutes([route])}
      </Routes>
    </MemoryRouter>
  )
}

describe('renderRoutes workspace destinations', () => {
  afterEach(() => {
    delete window.__HMS_RUNTIME_CONFIG__
  })

  it.each([
    ['/patients/create', '/patients/find-or-register'],
    ['/patients/my-patients', '/patients?tab=mine'],
  ])('resolves the %s alias without an intermediate layout', (alias, expected) => {
    const source = patientRoutes.find(route => route.path === alias)
    const target = {
      path: expected.split('?')[0],
      layout: ROUTE_LAYOUTS.BARE,
      component: Destination,
      roles: null,
    }
    render(
      <MemoryRouter initialEntries={[alias]}>
        <Routes>{renderRoutes([source, target])}</Routes>
      </MemoryRouter>
    )
    expect(screen.getByText(expected)).toBeInTheDocument()
  })

  it.each([['duty-roster', 'duty'], ['roster-setup', 'setup'], ['roster-builder', 'builder']])(
    'mounts the %s route in Rust V2 with the expected audience', (path, mode) => {
      const route = adminRoutes.find((entry) => entry.path === `/admin/organization/${path}`)
      window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
      renderRoute({
        ...route,
        component: ({ mode: selected }) => <div>Roster mode {selected}</div>,
        layout: ROUTE_LAYOUTS.BARE,
        title: undefined,
        breadcrumbs: undefined,
      })
      expect(screen.getByText(`Roster mode ${mode}`)).toBeInTheDocument()
    },
  )
})
