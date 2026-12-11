import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import PublicAuthApp from '../PublicAuthApp'

vi.mock('@/lib/auth.jsx', () => ({ useAuth: () => ({ resetPassword: vi.fn() }) }))

it.each([
  ['/reset-password', 'Reset your password'],
  ['/reset-password/confirm', 'Invalid Reset Link'],
])('loads the requested password recovery form at %s', async (path, name) => {
  render(<MemoryRouter initialEntries={[path]}><PublicAuthApp /></MemoryRouter>)
  expect(await screen.findByRole('heading', { name })).toBeVisible()
})
