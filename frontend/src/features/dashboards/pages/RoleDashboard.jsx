import { lazy, Suspense } from 'react'
import { Navigate } from 'react-router-dom'
import { useAuth } from '@/lib/auth'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { optionalReadAccess } from '@/shared/lib/optionalReadAccess'
import { Layout } from '@/components/layout/layout'
import { Skeleton } from '@/components/ui/skeleton'
import { useDashboardModuleGates } from '@/features/dashboards/hooks'
import {
  dashboardFeaturesForRole,
} from '@/features/dashboards/utils/moduleGates'

// Lazy load dashboard components
const ReceptionistDashboard = lazy(() => import('./ReceptionistDashboard'))
const AdminDashboard = lazy(() => import('./AdminDashboard'))
const BillingDashboardPage = lazy(() => import('../../billing/pages/BillingDashboardPage'))
const LabDashboardPage = lazy(() => import('../../laboratory/pages/LabDashboardPage'))
const PharmacyDispensingPage = lazy(() => import('../../pharmacy/pages/PharmacyDispensingPage'))

// Loading fallback for dashboards
function DashboardLoader() {
  return (
    <div className="space-y-6 p-6">
      <Skeleton className="h-10 w-64" />
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <Skeleton className="h-32 w-full rounded-lg" />
        <Skeleton className="h-32 w-full rounded-lg" />
        <Skeleton className="h-32 w-full rounded-lg" />
        <Skeleton className="h-32 w-full rounded-lg" />
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <Skeleton className="h-64 w-full rounded-lg" />
        <Skeleton className="h-64 w-full rounded-lg" />
      </div>
    </div>
  )
}

// Role to dashboard mapping
const ROLE_DASHBOARD_MAP = {
  // Admin gets full system overview
  admin: { component: AdminDashboard, hasLayout: false },
  
  // Clinical providers
  doctor: { redirectTo: '/my-work' },
  physician: { redirectTo: '/my-work' },
  practitioner: { redirectTo: '/my-work' },
  inpatient_doctor: { redirectTo: '/my-work' },
  
  // Nursing staff
  nurse: { redirectTo: '/my-work' },
  head_nurse: { redirectTo: '/my-work' },
  nurse_practitioner: { redirectTo: '/my-work' },
  
  // Front desk
  receptionist: { component: ReceptionistDashboard, hasLayout: false },
  
  // Support staff
  billing: { component: BillingDashboardPage, hasLayout: true },
  lab_technician: { component: LabDashboardPage, hasLayout: true },
  pharmacist: { component: PharmacyDispensingPage, hasLayout: true },
}

// Default dashboard for unknown roles
function DefaultDashboard({
  title = 'Welcome to Ossal',
  description = 'Your dashboard is being configured.',
}) {
  const { user } = useAuth()
  
  return (
    <Layout>
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-y-4">
        <h1 className="text-3xl font-bold">{title}</h1>
        <p className="text-muted-foreground">
          Hello, {user?.full_name || user?.email}! {description}
        </p>
        <p className="text-sm text-muted-foreground">
          Role: {user?.role || 'Unknown'}
        </p>
      </div>
    </Layout>
  )
}

export default function RoleDashboard() {
  const { user } = useAuth()
  const dashboardConfig = user?.role ? ROLE_DASHBOARD_MAP[user.role] : null
  const requiredFeatures = dashboardFeaturesForRole(user?.role)
  const adminUnavailable = isRustV2ApiMode() && user?.role === 'admin' && !optionalReadAccess(user).dashboardSnapshot
  const moduleGate = useDashboardModuleGates({ enabled: Boolean(dashboardConfig) && !adminUnavailable })
  const hasDynamicRedirect = typeof dashboardConfig?.resolveRedirect === 'function'
  
  if (!user?.role) {
    return <DefaultDashboard />
  }
  
  if (!dashboardConfig) {
    return <DefaultDashboard />
  }

  if (adminUnavailable) {
    return (
      <DefaultDashboard
        title="Dashboard unavailable"
        description="Your current access does not include this dashboard."
      />
    )
  }

  if ((requiredFeatures.length > 0 || hasDynamicRedirect) && moduleGate.isResolving) {
    return (
      <Layout>
        <DashboardLoader />
      </Layout>
    )
  }

  if (requiredFeatures.length > 0 && !moduleGate.canUse(requiredFeatures)) {
    return (
      <DefaultDashboard
        title="Dashboard unavailable"
        description="The module for your default dashboard is not enabled for this deployment."
      />
    )
  }
  
  if (dashboardConfig.redirectTo) {
    return <Navigate to={dashboardConfig.redirectTo} replace />
  }

  if (dashboardConfig.resolveRedirect) {
    return <Navigate to={dashboardConfig.resolveRedirect(moduleGate.enabledFeatures)} replace />
  }

  const { component: DashboardComponent, hasLayout } = dashboardConfig
  
  // Some dashboards have their own layout, others need the Layout wrapper
  if (hasLayout) {
    return (
      <Layout>
        <Suspense fallback={<DashboardLoader />}>
          <DashboardComponent />
        </Suspense>
      </Layout>
    )
  }
  
  return (
    <Suspense fallback={<DashboardLoader />}>
      <DashboardComponent />
    </Suspense>
  )
}
