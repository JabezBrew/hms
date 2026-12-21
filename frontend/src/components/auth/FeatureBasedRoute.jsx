import { useContext } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { AuthContext } from '@/lib/auth/AuthContext'
import { useSystemCapabilities } from '@/hooks/useSystemQueries'
import { PageLoader } from '@/shared/components/page/PageState'
import { areFeaturesEnabled, canStartIntake, canOpenCarePath, CARE_AREA_FEATURES, featureList, intakeCareArea } from '@/shared/lib/features'
import { userHasCapability } from '@/shared/lib/access'
import { transferServiceEnabled } from '@/shared/lib/workspaceAccess'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'

export function FeatureBasedRoute({ children, features, redirectTo = '/feature-unavailable' }) {
  const { pathname, search } = useLocation()
  const auth = useContext(AuthContext)
  const intake = isRustV2ApiMode() && intakeCareArea(pathname, search)
  const requiredFeatures = intake ? [...featureList(features), ...CARE_AREA_FEATURES[intake]] : featureList(features)
  const transfers = isRustV2ApiMode() && /^\/inventory\/transfers\/*$/i.test(pathname)
  const hasFeatureRequirements = requiredFeatures.length > 0
    || (transfers && userHasCapability(auth?.user, 'system.deployment_capabilities.view'))
  const {
    data: deploymentCapabilities,
    isLoading,
    isPending,
    admissionDenied,
  } = useSystemCapabilities({ enabled: hasFeatureRequirements })

  if (transfers && !transferServiceEnabled(auth?.user, deploymentCapabilities?.features)
    && !(hasFeatureRequirements && !deploymentCapabilities && (isLoading || isPending))) {
    return <Navigate to={redirectTo} replace />
  }
  if (!hasFeatureRequirements) {
    return children
  }

  if (admissionDenied || !canOpenCarePath(auth?.user, pathname) || (intake && !canStartIntake(auth?.user, intake))) {
    return <Navigate to={redirectTo} replace />
  }

  if (!deploymentCapabilities && (isLoading || isPending)) {
    return <PageLoader rows={3} />
  }

  if (areFeaturesEnabled(requiredFeatures, deploymentCapabilities?.features)) {
    return children
  }

  return <Navigate to={redirectTo} replace />
}
