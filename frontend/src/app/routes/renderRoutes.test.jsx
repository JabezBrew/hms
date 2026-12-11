import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { adminRoutes } from '@/features/admin/routes'
import { renderRoutes } from './renderRoutes'
import { ROUTE_LAYOUTS } from './routeTypes'

vi.mock('@/components/auth/FeatureBasedRoute', () => ({
  FeatureBasedRoute: ({ children }) => children,
}))

vi.mock('@/components/auth/RoleBasedRoute', () => ({
  RoleBasedRoute: ({ children }) => children,
}))

function renderRoute(route, initialEntry = route.path) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        {renderRoutes([route])}
        <Route path="/feature-unavailable" element={<div>Feature unavailable target</div>} />
      </Routes>
    </MemoryRouter>
  )
}

describe('renderRoutes Rust V2 support metadata', () => {
  afterEach(() => {
    delete window.__HMS_RUNTIME_CONFIG__
  })

  it('redirects Rust V2 users away from routes without a generated V2 contract', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }

    renderRoute({
      path: '/workflows/ward-round',
      component: () => <div>Ward round workflow</div>,
      roles: null,
      layout: ROUTE_LAYOUTS.BARE,
      rustV2Supported: false,
    })

    expect(screen.getByText('Feature unavailable target')).toBeInTheDocument()
    expect(screen.queryByText('Ward round workflow')).not.toBeInTheDocument()
  })

  it('keeps unsupported-in-Rust routes available outside Rust V2 mode', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' }

    renderRoute({
      path: '/workflows/ward-round',
      component: () => <div>Ward round workflow</div>,
      roles: null,
      layout: ROUTE_LAYOUTS.BARE,
      rustV2Supported: false,
    })

    expect(screen.getByText('Ward round workflow')).toBeInTheDocument()
  })

  it.each(['leadership-roles'])(
    'keeps the %s administration route available only in Django mode', (path) => {
      const route = adminRoutes.find((entry) => entry.path === `/admin/organization/${path}`)
      const probe = {
        ...route,
        component: () => <div>Legacy organization page</div>,
        layout: ROUTE_LAYOUTS.BARE,
        title: undefined,
        breadcrumbs: undefined,
      }

      window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
      const rustView = renderRoute(probe)
      expect(screen.getByText('Feature unavailable target')).toBeInTheDocument()
      expect(screen.queryByText('Legacy organization page')).not.toBeInTheDocument()
      rustView.unmount()

      window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' }
      renderRoute(probe)
      expect(screen.getByText('Legacy organization page')).toBeInTheDocument()
    },
  )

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
