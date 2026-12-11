import { lazy } from 'react'
import { Navigate } from 'react-router-dom'
import { useAuth } from '@/lib/auth'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { PageLoader } from '@/shared/components/page/PageState'
import { optionalReadAccess } from '@/shared/lib/optionalReadAccess'
import { useDashboardModuleGates } from '../hooks/useDashboardModuleGates'
import { NURSING_WARD_HOME_FEATURES } from '../utils/moduleGates'

const LegacyInpatientDashboard = lazy(() => import('./InpatientDoctorDashboard'))

function RustInpatientDestination() {
  const { user } = useAuth()
  const hasWardAccess = optionalReadAccess(user).wardWork
  const deployment = useDashboardModuleGates({ enabled: hasWardAccess })

  if (hasWardAccess && !deployment.admissionDenied && deployment.isResolving) {
    return <PageLoader rows={3} />
  }

  const destination = hasWardAccess
    && !deployment.admissionDenied
    && !deployment.isError
    && deployment.canUse(NURSING_WARD_HOME_FEATURES)
    ? '/care-areas/inpatient'
    : '/my-work'
  return <Navigate to={destination} replace />
}

export default function InpatientDashboardRoute() {
  return isRustV2ApiMode() ? <RustInpatientDestination /> : <LegacyInpatientDashboard />
}
