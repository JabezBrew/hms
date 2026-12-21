import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { PageShell } from '@/shared/components/page/PageShell'
import { Layout } from '../layout'

vi.mock('../OmniBar', () => ({ OmniBar: ({ clinical }) => <header>{clinical ? 'Clinical tools' : 'Global tools'}</header> }))
vi.mock('../sidebar', () => ({ AppSidebar: () => <nav aria-label="Main navigation" /> }))
vi.mock('../PageBreadcrumb', () => ({ PageBreadcrumb: () => <nav aria-label="Breadcrumbs" /> }))
vi.mock('@/lib/api/v2/runtime', () => ({ isRustV2ApiMode: () => true }))
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }))

describe('clinical application landmarks', () => {
  it('provides one main landmark for a clinical work area and a focusable skip destination', () => {
    render(
      <MemoryRouter initialEntries={['/my-work']}>
        <Layout>
          <PageShell>
            <p>Current clinic work</p>
          </PageShell>
        </Layout>
      </MemoryRouter>,
    )

    const landmarks = screen.getAllByRole('main')
    expect(landmarks).toHaveLength(1)
    expect(landmarks[0]).toHaveAttribute('id', 'main-content')
    expect(landmarks[0]).toHaveAttribute('tabindex', '-1')
    expect(landmarks[0]).toHaveTextContent('Current clinic work')
    expect(screen.getByRole('link', { name: 'Skip to main content' })).toHaveAttribute('href', '#main-content')
    expect(screen.getByRole('navigation', { name: 'Breadcrumbs' })).toBeInTheDocument()
    expect(screen.getByRole('banner')).toHaveTextContent('Global tools')
  })

  it('keeps the Chronicle drawer closed on entry and uses its slim toolbar instead of breadcrumbs', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/patients/record/chronicle']}>
        <Layout><PageShell>Chronicle</PageShell></Layout>
      </MemoryRouter>,
    )
    expect(screen.getByRole('banner')).toHaveTextContent('Clinical tools')
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
    expect(container.querySelector('[data-slot="sidebar-gap"]')).toBeNull()
    expect(screen.getByRole('main')).toHaveTextContent('Chronicle')
  })
})
