import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import PublicAuthApp from '../PublicAuthApp'

const warm = vi.hoisted(() => vi.fn())
vi.mock('@/shared/lib/networkProfile', () => ({ getNetworkProfile: () => 'fast' }))
vi.mock('../AuthenticatedApp', () => { warm(); return { default: () => null } })

vi.mock('@/lib/auth.jsx', () => ({ useAuth: () => ({ resetPassword: vi.fn() }) }))

it.each([
  ['/reset-password', 'Reset your password'],
  ['/reset-password/confirm', 'Invalid Reset Link'],
])('loads the requested password recovery form at %s', async (path, name) => {
  render(<MemoryRouter initialEntries={[path]}><PublicAuthApp /></MemoryRouter>)
  expect(await screen.findByRole('heading', { name })).toBeVisible()
})

it('warms authenticated code only after a credential input gains focus on a fast link', async () => {
  render(<MemoryRouter initialEntries={['/login']}><PublicAuthApp /></MemoryRouter>)
  await vi.dynamicImportSettled()
  expect(warm).not.toHaveBeenCalled()
  fireEvent.focus(screen.getByLabelText('Email Address'))
  await vi.dynamicImportSettled()
  expect(warm).toHaveBeenCalledOnce()
})
