import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { AuthContext } from '@/lib/auth/AuthContext'
import { OmniSearchProvider } from '../OmniSearchProvider'

const role = {
  id: 'operator', role: 'doctor',
  accessContext: { permission_version: 1, features: ['patients', 'inventory', 'nursing', 'laboratory', 'wards'] },
}
const config = window.__HMS_RUNTIME_CONFIG__
let calls
let reply

function Location() {
  const { pathname, search } = useLocation()
  return <output data-testid="current">{pathname + search}</output>
}

function mount(session = role) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = user => (
    <QueryClientProvider client={client}>
      <AuthContext.Provider value={{ user, facilityCode: 'TEST', isAuthenticated: true, sessionReady: true }}>
        <MemoryRouter>
          <OmniSearchProvider><Location /></OmniSearchProvider>
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>
  )
  const view = render(tree(session))
  return { client, switchTo: user => view.rerender(tree(user)) }
}

async function open() {
  fireEvent.keyDown(document, { key: 'k', metaKey: true })
  const field = await screen.findByRole('combobox', { name: 'Search pages, actions and records' })
  await waitFor(() => expect(field).toHaveFocus())
  return field
}

function change(input, value) {
  fireEvent.change(input, { target: { value } })
}

function startSearchClock() {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
}

function advance(ms) {
  return act(() => vi.advanceTimersByTimeAsync(ms))
}

function result(title, id = 'test') {
  return { id, title, route_path: '/inventory/items/' + id }
}

function response(data) {
  return Response.json({ data })
}

describe('Omni keyboard workflow over the V2 client', () => {
  beforeEach(() => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    calls = []
    reply = () => response({ groups: {} })
    vi.stubGlobal('fetch', vi.fn(async (url, options) => {
      if (!url.endsWith('/api/v2/search/omni') || options.method !== 'POST') throw Error('Unexpected operation')
      const request = JSON.parse(options.body)
      calls.push({ ...request, signal: options.signal })
      return request.q ? reply(request) : response({ query: '', groups: {} })
    }))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    window.__HMS_RUNTIME_CONFIG__ = config
  })

  it('clears old options immediately, cancels superseded work and ignores a late response', async () => {
    const held = Promise.withResolvers()
    reply = ({ q }) => q === 'hold' ? held.promise : response({ query: q, groups: { inventory: [result(q)] } })
    const { client } = mount()
    const field = await open()
    change(field, 'synthetic-first')
    await screen.findByText('synthetic-first')
    change(field, 'hold')
    expect(screen.queryByText('synthetic-first')).not.toBeInTheDocument()
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(screen.getByTestId('current')).toHaveTextContent(/^\/$/)
    await waitFor(() => expect(calls.at(-1).q).toBe('hold'))
    const signal = calls.at(-1).signal
    change(field, 'synthetic-last')
    await waitFor(() => expect(signal.aborted).toBe(true))
    await screen.findByText('synthetic-last')
    await act(async () => held.resolve(response({ groups: { inventory: [result('later')] } })))
    expect(screen.queryByText('later')).not.toBeInTheDocument()
    expect(screen.getByText('synthetic-last')).toBeInTheDocument()
    expect(JSON.stringify(client.getQueryCache().getAll().map(q => q.queryKey))).not.toContain('synthetic')
    expect(JSON.stringify(localStorage)).not.toContain('synthetic-last')
  })

  it('dispatches once after a typing burst, adapting the wait between 200 and 300 ms', async () => {
    mount()
    const field = await open()
    await waitFor(() => expect(calls).toHaveLength(1))
    startSearchClock()
    for (const term of ['A', 'Ab', 'Abc', 'Abcd', 'Abcde']) {
      change(field, term)
      await advance(160)
    }
    await advance(39)
    expect(calls.filter(call => call.q)).toHaveLength(0)
    await advance(1)
    expect(calls.filter(call => call.q)).toHaveLength(1)
    expect(calls.at(-1).q).toBe('Abcde')

    await advance(150)
    change(field, 'Abcdef')
    await advance(299)
    expect(calls.filter(call => call.q)).toHaveLength(1)
    await advance(1)
    expect(calls.filter(call => call.q)).toHaveLength(2)
    expect(calls.at(-1).q).toBe('Abcdef')
  })

  it('waits 200 ms after a paste or replacement and cancels immediately on a local command', async () => {
    const held = Promise.withResolvers()
    reply = () => held.promise
    mount()
    const field = await open()
    await waitFor(() => expect(calls).toHaveLength(1))
    startSearchClock()
    change(field, 'synthetic-paste')
    await advance(120)
    change(field, 'synthetic-replacement')
    await advance(199)
    expect(calls.filter(call => call.q)).toHaveLength(0)
    await advance(1)
    expect(calls.filter(call => call.q)).toHaveLength(1)
    const search = calls.at(-1)
    expect(search.q).toBe('synthetic-replacement')
    change(field, '> settings')
    expect(search.signal.aborted).toBe(true)
    expect(screen.getByText('/settings')).toBeInTheDocument()
    await act(async () => held.resolve(response({ groups: {} })))
    await advance(301)
    expect(calls.filter(call => call.q)).toHaveLength(1)
  })

  it('debounces a return to the same term after its original request was aborted', async () => {
    const held = Promise.withResolvers()
    reply = () => held.promise
    mount()
    const field = await open()
    await waitFor(() => expect(calls).toHaveLength(1))
    startSearchClock()
    change(field, 'alpha')
    await advance(200)
    expect(calls.filter(call => call.q)).toHaveLength(1)
    change(field, 'beta')
    expect(calls.at(-1).signal.aborted).toBe(true)
    await advance(100)
    change(field, 'alpha')
    await advance(199)
    expect(calls.filter(call => call.q)).toHaveLength(1)
    await advance(1)
    expect(calls.filter(call => call.q)).toHaveLength(2)
    expect(calls.at(-1).q).toBe('alpha')
    await act(async () => held.resolve(response({ groups: {} })))
  })

  it.each([false, true])('offers waiting-room visits only with outpatient access (%s)', async outpatient => {
    const features = ['patients', 'encounters', 'appointments']
    const permissions = ['encounter.view', 'patient.demographics.view']
    if (outpatient) permissions.push('appointment.view')
    mount({
      ...role, adminAccess: { capabilities: permissions },
      accessContext: { permission_version: 1, features, patient_visibility: ['demographics'] },
    })
    reply = () => response({ groups: {
      visits: [{ id: 'visit', title: 'Waiting visit', route_path: '/clinics/example/waiting-room?visit=visit' }],
      encounters: [{ id: 'encounter', title: 'Matching encounter', route_path: '/encounters/example' }],
    } })
    const field = await open()
    change(field, 'example')
    await screen.findByText('Matching encounter')
    expect(Boolean(screen.queryByText('Waiting visit'))).toBe(outpatient)
    change(field, 'visit: example')
    if (outpatient) {
      await screen.findByText('Waiting visit')
      expect(calls.at(-1).types).toEqual(['visits'])
    } else {
      expect(screen.getByText(/This search is unavailable/)).toBeInTheDocument()
      expect(screen.queryByText('Waiting visit')).not.toBeInTheDocument()
    }
  })

  it('removes unavailable service choices and rejects typed shortcuts without searching', async () => {
    mount({ ...role, accessContext: { permission_version: 1, features: ['patients', 'encounters'] } })
    const field = await open()
    await waitFor(() => expect(calls).toHaveLength(1))
    change(field, '?')
    expect(screen.queryByText('Wards')).not.toBeInTheDocument()
    expect(screen.queryByText('Fluid balance')).not.toBeInTheDocument()
    change(field, 'ward: example')
    expect(screen.getByText(/This search is unavailable/)).toBeInTheDocument()
    startSearchClock()
    await advance(350)
    change(field, 'fluids example')
    await advance(350)
    expect(calls).toHaveLength(1)
    expect(screen.getByText(/This search is unavailable/)).toBeInTheDocument()
  })

  it('coalesces rapid typing and narrows the existing term using the category picker', async () => {
    reply = () => response({ groups: { inventory: [result('Stock row')], wards: [{ id: 'test', title: 'Ward row' }] } })
    mount()
    const field = await open()
    for (const term of ['A', 'Ab', 'Ab-', 'Ab-90']) change(field, term)
    await screen.findByText('Stock row')
    expect(calls.filter(r => r.q)).toHaveLength(1)
    expect(calls.at(-1)).toMatchObject({ q: 'Ab-90', types: [], limit: 8 })
    const filter = screen.getByRole('combobox', { name: 'Search in' })
    change(filter, 'inventory')
    expect(field).toHaveFocus()
    expect(field).toHaveValue('stock: Ab-90')
    await screen.findByText('Stock row')
    expect(calls.at(-1)).toMatchObject({ q: 'Ab-90', types: ['inventory'], limit: 25 })
    expect(screen.queryByText('Ward row')).not.toBeInTheDocument()
    expect(screen.queryByText(/no matching/i)).not.toBeInTheDocument()
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(screen.getByTestId('current')).toHaveTextContent('/inventory/items/test'))
  })

  it('sets a patient shortcut once and preserves identity review before a Chronicle action', async () => {
    reply = () => response({ groups: { patients: [{ id: 'test', title: 'Synthetic record', route_path: '/patients/test' }] } })
    mount()
    const field = await open()
    change(field, 'vitals')
    fireEvent.click(screen.getByRole('option', { name: /Vitals vitals/ }))
    expect(field).toHaveValue('vitals ')
    change(field, 'vitals Test')
    fireEvent.click(await screen.findByText('Synthetic record'))
    expect(calls.at(-1)).toMatchObject({ types: ['patients'], q: 'Test' })
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(screen.getByTestId('current')).toHaveTextContent('/patients/test?action=vitals')
  })

  it('never reuses a draft, selection or cached search across changes to the current grant', async () => {
    reply = () => response({ groups: { patients: [{ id: 'test', title: 'First scope' }] } })
    const { switchTo } = mount()
    const field = await open()
    change(field, '# Ab')
    await screen.findByText('First scope')
    switchTo({ ...role, accessContext: { ...role.accessContext, permission_version: 2 } })
    const replacement = await screen.findByPlaceholderText('Type a command or search...')
    expect(replacement).toHaveValue('')
    expect(screen.queryByText('First scope')).not.toBeInTheDocument()
    reply = () => response({ groups: { patients: [{ id: 'test', title: 'New scope' }] } })
    change(replacement, '# Ab')
    fireEvent.click(await screen.findByText('New scope'))
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    switchTo({ ...role, id: 'other' })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.queryByText('New scope')).not.toBeInTheDocument()
  })

  it('distinguishes failures from a successful empty search and retries the active term', async () => {
    reply = () => Response.json({ error: { code: 'search_failed' } }, { status: 409 })
    mount()
    const field = await open()
    change(field, 'lab: Ab')
    const retry = await screen.findByText('Retry search')
    expect(screen.queryByText(/No results/)).not.toBeInTheDocument()
    reply = () => response({ groups: {} })
    fireEvent.click(retry)
    await screen.findByText(/No results found/)
    expect(calls.filter(r => r.q && r.types[0] === 'laboratory')).toHaveLength(2)
  })

  it('finds shortcuts locally and keeps the search term when selecting a filter from the guide', async () => {
    mount()
    const field = await open()
    change(field, 'Ab-20')
    await screen.findByText(/No results found/)
    fireEvent.click(screen.getByRole('button', { name: /Shortcuts/ }))
    expect(field).toHaveValue('?')
    startSearchClock()
    change(field, '?lab')
    await advance(301)
    vi.useRealTimers()
    expect(calls.filter(call => call.q)).toHaveLength(1)
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(field).toHaveValue('lab: Ab-20')
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ q: 'Ab-20', types: ['laboratory'] }))
  })

  it('does not send blocked, short, overlong or pages-only input to record search', async () => {
    mount()
    const field = await open()
    await waitFor(() => expect(calls).toHaveLength(1))
    startSearchClock()
    for (const term of ['@ Ab', 'lab:', 'stock: A', '# ' + 'X'.repeat(121), '> setings']) {
      change(field, term)
      await advance(301)
    }
    vi.useRealTimers()
    expect(calls).toHaveLength(1)
    expect(screen.getByText('/settings')).toBeInTheDocument()
    fireEvent.keyDown(field, { key: 'k', ctrlKey: true })
    await waitFor(() => expect(field).not.toBeInTheDocument())
  })
})
