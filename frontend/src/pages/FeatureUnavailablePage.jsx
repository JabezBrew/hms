import { Button } from '@/components/ui/button'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '@/lib/auth'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'

const getRoleHomePage = (role) => {
  if (['nurse', 'head_nurse', 'nurse_practitioner'].includes(role)) {
    return '/patients'
  }
  if (['doctor', 'inpatient_doctor', 'practitioner', 'physician'].includes(role)) {
    return isRustV2ApiMode() ? '/my-work' : '/dashboards/inpatient'
  }
  if (['receptionist', 'front_desk'].includes(role)) {
    return '/dashboards/reception'
  }
  if (role === 'admin') {
    return '/dashboards/admin'
  }
  return '/'
}

export default function FeatureUnavailablePage() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const homePage = getRoleHomePage(user?.role)

  return (
    <div className="hms-workspace-shell flex min-h-svh flex-col items-center justify-center p-4 text-center">
      <div className="hms-workspace-sheet w-full max-w-md space-y-6 p-8 sm:p-10">
        <div className="space-y-2">
          <h1 className="font-display text-3xl sm:text-4xl text-foreground">
            Feature Unavailable
          </h1>
          <p className="text-sm sm:text-base text-muted-foreground">
            This module is not enabled for the current deployment.
          </p>
        </div>
        <div className="flex flex-col justify-center gap-2 min-[400px]:flex-row">
          <Button onClick={() => navigate(-1)}>Go Back</Button>
          <Button variant="outline" onClick={() => navigate(homePage)}>Go to Dashboard</Button>
        </div>
      </div>
    </div>
  )
}
