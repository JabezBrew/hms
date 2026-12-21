import { OmniBar } from "./OmniBar"
import { AppSidebar } from "./sidebar"
import { PageBreadcrumb } from "./PageBreadcrumb"
import { WorkspaceTabs } from "./WorkspaceTabs"
import { useMatch } from 'react-router-dom'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { ReadOnlyBanner } from '@/components/readonly'
import {
  Sidebar,
  SidebarProvider,
  SidebarInset,
} from "@/components/ui/sidebar"

// Read sidebar state from cookie
function getSidebarDefaultOpen() {
  if (typeof document === 'undefined') return true
  const match = document.cookie.match(/(?:^|; )sidebar_state=([^;]*)/)
  if (match) {
    return match[1] === 'true'
  }
  return true
}

export function Layout({ children }) {
  const chart = useMatch('/patients/:id/chronicle')
  const clinical = isRustV2ApiMode() && Boolean(chart)
  return (
    <SidebarProvider drawerOnly={clinical} defaultOpen={getSidebarDefaultOpen()}>
      <div className="hms-workspace-shell relative min-h-svh w-full">
        {/* Skip link for keyboard navigation */}
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:z-[100] focus:top-2 focus:left-2 focus:px-4 focus:py-2 focus:bg-card focus:text-foreground focus:border focus:border-ring focus:rounded-lg focus:shadow-lg"
        >
          Skip to main content
        </a>
        <OmniBar clinical={clinical} />
        <div className={clinical ? 'flex min-h-svh w-full pt-14' : 'flex min-h-svh w-full pt-16'}>
          <Sidebar variant="floating">
            <AppSidebar />
          </Sidebar>
          <SidebarInset className={clinical ? 'min-w-0 flex-1 bg-transparent md:p-2' : 'bg-transparent p-0 md:p-2 lg:p-3 lg:pl-0 flex-1 min-w-0 flex flex-col'}>
            <main
              id="main-content"
              tabIndex={-1}
              data-perf-ready="app-shell"
              className="hms-workspace-sheet w-full min-w-0 flex-1 flex flex-col"
            >
              <ReadOnlyBanner />
              {!clinical && <PageBreadcrumb />}
              {!clinical && isRustV2ApiMode() && <WorkspaceTabs />}
              {children}
            </main>
          </SidebarInset>
        </div>
      </div>
    </SidebarProvider>
  )
}
