import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import App from '@/App'
import { json, pending, failure, token } from '@/features/auth/__tests__/fixtures'
import { __resetV2ApiClientForTests } from '@/lib/api/v2/session'
import { setAuthValue } from '@/lib/auth-storage'
import { queryClient } from '@/lib/react-query'
import LoginEntry from '../LoginEntry'

const config = window.__HMS_RUNTIME_CONFIG__
let requests

beforeEach(() => {
  vi.stubGlobal('location', new URL('/login', 'http://localhost'))
  localStorage.clear()
  sessionStorage.clear()
  __resetV2ApiClientForTests()
  window.__HMS_RUNTIME_CONFIG__ = {
    apiMode: 'rust-v2',
    v2ApiBaseUrl: 'http://localhost/api/v2',
    defaultFacilityCode: 'HMS',
  }
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }))
  requests = []
  vi.stubGlobal('fetch', async url => {
    const path = new URL(url).pathname
    requests.push(path)
    return path.endsWith('/auth/login') ? json(pending()) : failure('unavailable')
  })
})

afterEach(() => {
  cleanup()
  queryClient.clear()
  __resetV2ApiClientForTests()
  localStorage.clear()
  sessionStorage.clear()
  window.__HMS_RUNTIME_CONFIG__ = config
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function entry(runtime, early = true) {
  return <StrictMode><LoginEntry runtime={runtime} early={early} /></StrictMode>
}

function completeForm() {
  fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: 'synthetic@example.test' } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Synthetic sign-in' } })
  expect(screen.queryByLabelText('Facility Code')).not.toBeInTheDocument()
}

it('keeps the same focused fields as the real provider connects', async () => {
  const view = render(entry())
  expect(screen.getByRole('img', { name: 'Ossal' })).toBeVisible()
  completeForm()
  const password = screen.getByLabelText('Password')
  fireEvent.click(screen.getByRole('button', { name: 'Show password' }))
  expect(password).toHaveAttribute('type', 'text')
  fireEvent.click(screen.getByRole('button', { name: 'Hide password' }))
  password.focus()
  view.rerender(entry(App))
  await act(async () => {})
  expect(screen.getByLabelText('Password')).toBe(password)
  expect(password).toHaveFocus()
  expect(password).toHaveAttribute('type', 'password')
  expect(requests).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }))
  expect(await screen.findByRole('heading', { name: 'Verify your sign-in' })).toBeVisible()
  expect(requests).toEqual(['/api/v2/auth/login'])
})

it('admits a single early submit through the real provider and requires the actual second factor', async () => {
  const view = render(entry())
  completeForm()
  const button = screen.getByRole('button', { name: 'Sign In' })
  fireEvent.click(button)
  fireEvent.submit(button.form)
  expect(button).toBeDisabled()
  expect(requests).toHaveLength(0)
  view.rerender(entry(App))
  expect(await screen.findByRole('heading', { name: 'Verify your sign-in' })).toBeVisible()
  expect(requests).toEqual(['/api/v2/auth/login'])
  expect(screen.queryByLabelText('Password')).toBeNull()
  expect(document.querySelector('[data-perf-ready="app-shell"]')).toBeNull()
  fireEvent.click(screen.getByText('Cancel and restart sign-in'))
  expect(await screen.findByLabelText('Password')).toHaveValue('')
})

it('offers password sign-in without passkey enrollment before and after loading', async () => {
  const view = render(entry())
  expect(screen.queryByRole('button', { name: /passkey/i })).toBeNull()
  view.rerender(entry(App))
  expect(await screen.findByRole('button', { name: 'Sign In' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: /passkey/i })).toBeNull()
  expect(requests).toHaveLength(0)
})

it.each(['pagehide', 'download failure', 'unmount'])('does not replay an early submit after %s', async reason => {
  const view = render(entry())
  completeForm()
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }))
  if (reason === 'pagehide') {
    fireEvent(window, new Event('pagehide'))
    view.rerender(entry(App))
    expect(await screen.findByLabelText('Password')).toHaveValue('')
  } else if (reason === 'unmount') {
    view.unmount()
  } else {
    view.rerender(entry(null))
    expect(screen.getByRole('alert')).toHaveTextContent('could not finish loading')
    expect(screen.queryByLabelText('Password')).toBeNull()
  }
  await act(async () => {})
  expect(requests).toHaveLength(0)
})

it('leaves a restoring session to the normal provider', () => {
  render(entry(undefined, false))
  expect(screen.queryByLabelText('Password')).toBeNull()
})

it.each(['Sign In'])('retires a pending %s on a brief outage before the provider connects', async name => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  const view = render(entry())
  completeForm()
  fireEvent.click(screen.getByRole('button', { name }))
  online.mockReturnValue(false)
  fireEvent(window, new Event('offline'))
  expect(screen.getByRole('status')).toHaveTextContent('offline')
  expect(screen.queryByLabelText('Password')).toBeNull()
  online.mockReturnValue(true)
  fireEvent(window, new Event('online'))
  view.rerender(entry(App))
  await act(async () => {})
  expect(requests).toHaveLength(0)
  expect(screen.getByLabelText('Password')).toHaveValue('')
  expect(screen.getByLabelText('Email Address')).toHaveValue('')
  completeForm()
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }))
  expect(await screen.findByRole('heading', { name: 'Verify your sign-in' })).toBeVisible()
  expect(requests).toEqual(['/api/v2/auth/login'])
})

it.each([true, false])('does not collect credentials on offline return and recovers on a new link (early %s)', async early => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  render(entry(App, early))
  expect(await screen.findByRole('status')).toHaveTextContent('offline')
  expect(screen.queryByLabelText('Email Address')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Sign In' })).toBeNull()
  online.mockReturnValue(true)
  fireEvent(window, new Event('online'))
  expect(await screen.findByRole('button', { name: 'Sign In' })).toBeEnabled()
  expect(requests).toHaveLength(0)
  completeForm()
  online.mockReturnValue(false)
  fireEvent.submit(screen.getByRole('button', { name: 'Sign In' }).form)
  fireEvent(window, new Event('offline'))
  expect(screen.getByRole('status')).toHaveTextContent('offline')
  expect(requests).toHaveLength(0)
})

it('allows a Hospital Edge workstation to sign in over the LAN during a WAN outage', () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  Object.assign(window.__HMS_RUNTIME_CONFIG__, { hospitalEdge: 'true', apiBaseUrl: '/api', v2ApiBaseUrl: '/api/v2', wsUrl: '' })
  render(entry())
  expect(screen.getByRole('button', { name: 'Sign In' })).toBeEnabled()
  expect(requests).toHaveLength(0)
})

it('discards a submit after another tab establishes an identity', async () => {
  const view = render(entry())
  completeForm()
  view.rerender(entry(App))
  await act(async () => {})
  setAuthValue('user', JSON.stringify({ facilityCode: 'HMS' }))
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }))
  await act(async () => {})
  expect(requests).toHaveLength(0)
  expect(screen.getByLabelText('Password')).toHaveValue('')
})

it.each([
  ['/reset-password', 'Reset your password'],
  ['/reset-password/confirm', 'Invalid Reset Link'],
])('retains password recovery without workspace providers at %s', async (path, title) => {
  vi.stubGlobal('location', new URL(path, 'http://localhost'))
  render(entry(App, false))
  expect(await screen.findByRole('heading', { name: title })).toBeVisible()
  expect(requests).toHaveLength(0)
})

it('keeps the recovery form mounted until it can confirm the email-only request', async () => {
  vi.stubGlobal('location', new URL('/reset-password', 'http://localhost'))
  let resolveRequest
  const reply = new Promise(resolve => { resolveRequest = resolve })
  vi.stubGlobal('fetch', async (url, options) => {
    requests.push(new URL(url).pathname)
    expect(Object.keys(JSON.parse(options.body))).toEqual(['email'])
    expect(new Headers(options.headers).has('X-Facility-Code')).toBe(false)
    return reply
  })
  render(entry(App, false))
  const email = await screen.findByLabelText('Email')
  fireEvent.change(email, { target: { value: 'synthetic@example.test' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }))
  await waitFor(() => expect(requests).toEqual(['/api/v2/auth/password-reset/request']))
  expect(email).toBeDisabled()
  await act(async () => resolveRequest(json({ accepted: true })))
  expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Back to login' })).toHaveAttribute('href', '/login')
})

it('routes an early successful submit through the forced password change gate', async () => {
  // The shared test setup stubs window.location. Synchronize it with this
  // history adapter so BrowserRouter sees its own redirects.
  function navigate(state, _, url) {
    window.location = new URL(url, window.location)
    this.state = state
  }
  vi.stubGlobal('history', { state: { idx: 0 }, pushState: navigate, replaceState: navigate })
  vi.stubGlobal('fetch', async url => {
    const path = new URL(url).pathname
    requests.push(path)
    return path.endsWith('/auth/login') ? json(token(null, { password_change_required: true })) : failure('unavailable')
  })
  const view = render(entry())
  completeForm()
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }))
  view.rerender(entry(App))
  const change = await screen.findByRole('heading', { name: 'Update Your Password' }, { timeout: 5000 })
  expect(change).toBeVisible()
  expect(requests).toEqual(['/api/v2/auth/login'])
  expect(screen.queryByLabelText('Email Address')).toBeNull()
  expect(document.querySelector('[data-perf-ready="app-shell"]')).toBeNull()
})
