import { StrictMode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { BrowserRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { clearSessionData } from '@/lib/sessionPrivacy'
import { captureResetLink, forgetResetLink, resetLinkToken } from '@/lib/resetLink'
import { prepareHistory, routerWindow } from '../privateHistory'

function browser(path, initialState = null) {
  const stack = [{ url: new URL(path, 'https://example.invalid'), state: initialState }]
  let index = 0
  const visit = () => { window.location = stack[index].url }
  vi.stubGlobal('location', stack[0].url)
  vi.stubGlobal('history', {
    get state() { return stack[index].state },
    pushState(state, title, path) {
      stack.splice(++index)
      this.replaceState(state, title, path)
    },
    replaceState(state, title, path) {
      stack[index] = { state, url: new URL(path ?? window.location.href, window.location.href) }
      visit()
    },
    go(delta) {
      index += delta
      visit()
      window.dispatchEvent(new PopStateEvent('popstate'))
    },
  })
  return stack
}

function Handoff() {
  const { pathname, search, state } = useLocation()
  const navigate = useNavigate()
  return <>
    <output>{pathname + search + JSON.stringify(state)}</output>
    <button onClick={() => navigate('/appointments/create?patient=private-id&tab=queue&description=private-detail&overbookReason=private-reason', {
      state: { nested: { search: 'private-search', appointmentId: 'private-appointment' } },
    })}>Create</button>
    <button onClick={() => navigate('/settings')}>Next</button>
  </>
}

afterEach(() => {
  clearSessionData()
  forgetResetLink()
  vi.unstubAllGlobals()
})

it('retains filter and handoff context through Back without serializing it, then forgets the workspace', () => {
  const stack = browser('/billing')
  prepareHistory()
  render(<BrowserRouter window={routerWindow}><Handoff /></BrowserRouter>)
  fireEvent.click(screen.getByText('Create'))
  expect(window.location.search).toBe('?tab=queue')
  expect(screen.getByRole('status')).toHaveTextContent('private-id')
  expect(screen.getByRole('status')).toHaveTextContent('private-detail')
  fireEvent.click(screen.getByText('Next'))
  expect(JSON.stringify(stack)).not.toContain('private-')
  act(() => window.history.go(-1))
  expect(screen.getByRole('status')).toHaveTextContent('private-search')
  act(() => window.history.go(1))
  clearSessionData()
  act(() => window.history.go(-1))
  expect(screen.getByRole('status')).not.toHaveTextContent('private-')
})

it('discards pre-upgrade history payloads, protects deep links and retires the previous chart on push', () => {
  const stack = browser('/patients/private-chart/chronicle?admission=private-id&title=private-title', { idx: 1, usr: { name: 'old-value' } })
  prepareHistory()
  expect(JSON.stringify(window.history.state)).not.toContain('old-value')
  expect(window.location.search).toBe('')
  render(<StrictMode><BrowserRouter window={routerWindow}><Handoff /></BrowserRouter></StrictMode>)
  expect(screen.getByRole('status')).toHaveTextContent('private-title')
  fireEvent.click(screen.getByText('Next'))
  expect(JSON.stringify(stack)).not.toContain('private-')
  act(() => window.history.go(-1))
  expect(screen.getByRole('status')).toHaveTextContent('private-chart')
  expect(screen.getByRole('status')).toHaveTextContent('private-id')
})

it.each(['?', '#'])('removes reset links using %s before application startup', marker => {
  const stack = browser('/reset-password/confirm' + marker + 'token=synthetic%2Bvalue')
  captureResetLink()
  expect(resetLinkToken()).toBe('synthetic+value')
  expect(JSON.stringify(stack)).not.toContain('synthetic')
  expect(window.location.href).toBe('https://example.invalid/reset-password/confirm')
})
