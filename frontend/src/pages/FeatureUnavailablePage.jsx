import { Button } from '@/components/ui/button'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '@/lib/auth'
import { useWorkspaceHome } from '@/shared/hooks/useWorkspaceHome'

export default function FeatureUnavailablePage() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const { home, pending } = useWorkspaceHome(user)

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
          <Button variant="outline" disabled={pending} onClick={() => navigate(home || '/settings', { replace: true })}>
            {pending || home ? 'Go to Dashboard' : 'Go to Settings'}
          </Button>
        </div>
      </div>
    </div>
  )
}
