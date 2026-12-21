import { Navigate } from 'react-router-dom'
import { useAuth } from '@/lib/auth'
import { Layout } from '@/components/layout/layout'
import { PageHeader } from '@/shared/components/page/PageHeader'
import { PageShell } from '@/shared/components/page/PageShell'
import { PageState } from '@/shared/components/page/PageState'
import { useWorkspaceHome } from '@/shared/hooks/useWorkspaceHome'

export default function RoleDashboard() {
  const { user } = useAuth()
  const { home, pending } = useWorkspaceHome(user)

  if (home) return <Navigate to={home} replace />

  return (
    <Layout>
      <PageShell>
        {pending ? (
          <PageState variant="loading" title="Loading dashboard" fullHeight={false} />
        ) : (
          <PageHeader title="Dashboard unavailable" description="Choose an available workspace from the menu or contact your administrator." />
        )}
      </PageShell>
    </Layout>
  )
}
