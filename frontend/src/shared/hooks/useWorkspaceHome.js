import { useSystemCapabilities } from '@/hooks/useSystemQueries'
import { workspaceHome, workspaceHomeNeedsFeatures } from '@/shared/lib/workspaceHome'

export function useWorkspaceHome(user) {
  const enabled = workspaceHomeNeedsFeatures(user)
  const { data, isLoading, isPending, admissionDenied } = useSystemCapabilities({ enabled })
  const pending = enabled && !admissionDenied && !data?.features && (isLoading || isPending)
  return {
    pending,
    home: pending ? null : workspaceHome(user, data?.features),
  }
}
