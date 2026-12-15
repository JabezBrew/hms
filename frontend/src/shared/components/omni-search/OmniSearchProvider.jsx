import * as React from 'react'
import { useLocation } from 'react-router-dom'

import { useAuthScope } from '@/features/auth/useAuthScope'
import { safeStorage } from '@/lib/safe-storage'
import { useAuth } from '@/lib/auth'
import { userCanAccess } from '@/shared/lib/access'
import { hashQueryValue } from '@/shared/lib/privateQueryKey'

import { OmniSearchContext } from './OmniSearchContext'
import { staticPages } from './pageIndex'

const STORAGE_KEY = 'omni_recent_pages'
const MAX_RECENT_PAGES = 8
const OmniSearchDialog = React.lazy(() =>
  import('./OmniSearchDialog').then((module) => ({ default: module.OmniSearchDialog }))
)

function readRecentPages() {
  const stored = safeStorage.getJSON(STORAGE_KEY, [])
  if (!Array.isArray(stored)) return []
  const pages = new Map()
  for (const item of stored) {
    const page = staticPages.get(item?.path)
    if (!page || pages.has(page.path) || !Number.isFinite(item.ts)) continue
    pages.set(page.path, { path: page.path, label: page.label, ts: item.ts })
    if (pages.size >= MAX_RECENT_PAGES) break
  }
  return [...pages.values()]
}

export function OmniSearchProvider({ children }) {
  const { user, facilityCode, isAuthenticated, sessionReady } = useAuth()
  const authScope = useAuthScope(user)
  const admitted = Boolean(user?.id && isAuthenticated !== false && sessionReady !== false)
  const scope = hashQueryValue(JSON.stringify([authScope, facilityCode, user?.role, admitted]))
  const { pathname } = useLocation()
  const page = staticPages.get(pathname)
  const recentPage = page && userCanAccess(user, page) ? page : null
  const [mounted, setMounted] = React.useState(false)
  const [open, setOpenState] = React.useState(false)
  const [recentPages, setRecentPages] = React.useState(readRecentPages)
  const history = React.useRef(recentPages)
  const returnFocus = React.useRef(null)

  const setOpen = React.useCallback((nextOpen) => {
    if (nextOpen) {
      if (!admitted) return
      returnFocus.current = document.activeElement
      setMounted(true)
    }
    setOpenState(nextOpen)
  }, [admitted])
  const openDialog = React.useCallback(() => setOpen(true), [setOpen])
  const closeDialog = React.useCallback(() => setOpen(false), [setOpen])

  React.useEffect(() => {
    const onKeyDown = (e) => {
      if (e.defaultPrevented || e.isComposing || e.repeat || e.altKey) return
      if (e.key !== 'k' && e.key !== 'K') return
      if (!e.metaKey && !e.ctrlKey) return
      e.preventDefault()
      if (e.target?.closest?.('[role=alertdialog]')) return
      setOpen(!open)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, setOpen])

  React.useEffect(() => {
    if (!recentPage) return
    const entry = { path: recentPage.path, label: recentPage.label, ts: Date.now() }
    const next = [entry, ...history.current.filter(p => p.path !== entry.path)].slice(0, MAX_RECENT_PAGES)
    history.current = next
    safeStorage.setJSON(STORAGE_KEY, next)
    setRecentPages(next)
  }, [recentPage])

  const value = React.useMemo(
    () => ({ open: open && admitted, setOpen, openDialog, closeDialog, recentPages, scope, returnFocus }),
    [open, setOpen, openDialog, closeDialog, recentPages, scope, admitted]
  )

  return (
    <OmniSearchContext.Provider value={value}>
      {children}
      {mounted && admitted && (
        <React.Suspense fallback={null}>
          <OmniSearchDialog key={scope} />
        </React.Suspense>
      )}
    </OmniSearchContext.Provider>
  )
}
