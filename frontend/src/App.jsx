import { lazy, Suspense, useEffect, useLayoutEffect } from 'react'
import { routerWindow } from './app/privateHistory'
import { forgetResetLink } from './lib/resetLink'
import { BrowserRouter, useLocation } from 'react-router-dom'
import { AuthProvider, useAuth } from './lib/auth.jsx'
import { QueryClientProvider } from '@tanstack/react-query'
import RuntimeErrorGuard from './app/RuntimeErrorGuard'
import PublicAuthApp from './app/PublicAuthApp'
import PublicAuthLoader from './app/PublicAuthLoader'
import { isPublicAuthPath, loadAuthenticatedApp, preloadProtectedShell } from './app/sessionBoot'
import { queryClient } from './lib/react-query'
import { Skeleton } from './components/ui/skeleton'
import { PageLoader } from './shared/components/page/PageLoader'
import { isStandaloneOpsDashboardHost } from './features/ops/host'

const AuthenticatedApp = lazy(loadAuthenticatedApp)
const OpsDashboardApp = lazy(() => import('./app/OpsDashboardApp'))
const PasswordChangeRequiredApp = lazy(() => import('./app/PasswordChangeRequiredApp'))
const QueryDevtools = import.meta.env.DEV && import.meta.env.VITE_HMS_QUERY_DEVTOOLS === 'true'
  ? lazy(() => import('@tanstack/react-query-devtools').then(({ ReactQueryDevtools }) => ({ default: ReactQueryDevtools })))
  : null

// Main app content with routes
function AppContent({ connect }) {
  const { isAuthenticated, loading, passwordChangeRequired } = useAuth()
  const { pathname } = useLocation()
  const isOpsHost = isStandaloneOpsDashboardHost()
  useEffect(() => {
    if (isAuthenticated || !/^\/reset-password\/confirm\/?$/i.test(pathname)) forgetResetLink()
  }, [isAuthenticated, pathname])
  const isPublicAuthRoute = isPublicAuthPath(pathname)
  const isProtectedDeepLink = !isPublicAuthRoute && pathname !== '/'

  useEffect(() => {
    if (isOpsHost || !isProtectedDeepLink || navigator.onLine === false) {
      return
    }

    preloadProtectedShell(pathname)
  }, [isOpsHost, isProtectedDeepLink, pathname])

  // Only a signed-out login route may keep the early form mounted.
  useLayoutEffect(() => {
    if (connect && (isOpsHost || isAuthenticated || pathname !== '/login')) connect(null)
  }, [connect, isOpsHost, isAuthenticated, pathname])

  let appState
  let content

  if (isOpsHost) {
    appState = 'ops'
    content = (
      <Suspense fallback={<PageLoader />}>
        <OpsDashboardApp />
      </Suspense>
    )
  } else if (loading) {
    appState = 'booting'
    content = connect ? null : isPublicAuthRoute ? (
      <PublicAuthLoader />
    ) : (
      <div className="flex min-h-screen flex-col">
        {/* Skeleton for header */}
        <header className="border-b">
          <div className="flex h-16 items-center px-4">
            <Skeleton className="h-8 w-40" />
            <div className="ml-auto flex items-center gap-x-4">
              <Skeleton className="size-8 rounded-full" />
            </div>
          </div>
        </header>

        {/* Skeleton for main content */}
        <div className="flex flex-1">
          {/* Skeleton for sidebar */}
          <aside className="hidden w-64 border-r bg-muted/40 lg:block">
            <div className="flex flex-col gap-2 p-4">
              <Skeleton className="h-8 w-40" />
              <Skeleton className="h-8 w-36" />
              <Skeleton className="h-8 w-32" />
              <Skeleton className="h-8 w-38" />
            </div>
          </aside>

          {/* Skeleton for main content area */}
          <main className="flex-1 p-8">
            <div className="space-y-6">
              <Skeleton className="h-10 w-1/4" />
              <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                <Skeleton className="h-40 w-full rounded-lg" />
                <Skeleton className="h-40 w-full rounded-lg" />
                <Skeleton className="h-40 w-full rounded-lg" />
              </div>
            </div>
          </main>
        </div>
      </div>
    )
  } else if (!isAuthenticated) {
    appState = 'public'
    content = <PublicAuthApp connect={connect} />
  } else if (passwordChangeRequired) {
    appState = 'password-change-required'
    content = (
      <Suspense fallback={<PageLoader />}>
        <PasswordChangeRequiredApp />
      </Suspense>
    )
  } else {
    appState = 'authenticated'
    content = (
      <Suspense fallback={<PageLoader />}>
        <AuthenticatedApp />
      </Suspense>
    )
  }

  return (
    <RuntimeErrorGuard appState={appState}>
      {content}
    </RuntimeErrorGuard>
  )
}


function App({ connect }) {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter window={routerWindow}>
          <AppContent connect={connect} />
        </BrowserRouter>
      </AuthProvider>
      {QueryDevtools && <Suspense fallback={null}><QueryDevtools initialIsOpen={false} /></Suspense>}
    </QueryClientProvider>
  )
}

export default App
