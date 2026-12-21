import { Suspense } from 'react'
import { PageLoader } from '@/shared/components/page/PageLoader'
import { useAuth } from '@/lib/auth'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { WorkspaceNav } from '@/shared/components/page/WorkspaceNav'
import { userCanAccess } from '@/shared/lib/access'
import { canAccessPath } from '@/shared/lib/workspaceAccess'

export default function SettingsWorkspace({ tabs, selected }) {
  const { user } = useAuth()
  const rust = isRustV2ApiMode()
  const available = tabs.filter(tab => rust
    ? canAccessPath(user, tab.href)
    : !tab.rustOnly && userCanAccess(user, tab))
  const Page = selected.page

  return (
    <>
      <WorkspaceNav label="Settings" items={available} activeHref={selected.href} />
      <Suspense fallback={<PageLoader rows={3} fullHeight={false} />}>
        <Page />
      </Suspense>
    </>
  )
}
