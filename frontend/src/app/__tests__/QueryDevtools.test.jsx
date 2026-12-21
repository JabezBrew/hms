import { render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth.jsx', () => ({ AuthProvider: () => null }))
vi.mock('@tanstack/react-query-devtools', () => ({
  ReactQueryDevtools: () => <button>Query inspector</button>,
}))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

it.each([
  [true, undefined, false],
  [true, 'false', false],
  [true, 'true', true],
  [false, 'true', false],
])('shows the floating query inspector only in opted-in development (dev=%s, flag=%s)', async (dev, flag, visible) => {
  vi.stubEnv('DEV', dev)
  vi.stubEnv('VITE_HMS_QUERY_DEVTOOLS', flag)
  const { default: App } = await import('@/App')
  render(<App />)
  if (visible) {
    expect(await screen.findByRole('button', { name: 'Query inspector' })).toBeVisible()
  } else {
    await vi.dynamicImportSettled()
    expect(screen.queryByRole('button', { name: 'Query inspector' })).toBeNull()
  }
})
