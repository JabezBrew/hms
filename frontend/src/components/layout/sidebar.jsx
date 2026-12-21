import { Link, matchPath, useLocation } from 'react-router-dom'
import Bed from 'lucide-react/dist/esm/icons/bed.js'
import BookOpen from 'lucide-react/dist/esm/icons/book-open.js'
import Calendar from 'lucide-react/dist/esm/icons/calendar.js'
import ClipboardList from 'lucide-react/dist/esm/icons/clipboard-list.js'
import CreditCard from 'lucide-react/dist/esm/icons/credit-card.js'
import FileSearch from 'lucide-react/dist/esm/icons/file-search.js'
import FileText from 'lucide-react/dist/esm/icons/file-text.js'
import FlaskConical from 'lucide-react/dist/esm/icons/flask-conical.js'
import FolderTree from 'lucide-react/dist/esm/icons/folder-tree.js'
import Inbox from 'lucide-react/dist/esm/icons/inbox.js'
import LayoutDashboard from 'lucide-react/dist/esm/icons/layout-dashboard.js'
import Package from 'lucide-react/dist/esm/icons/package.js'
import Pill from 'lucide-react/dist/esm/icons/pill.js'
import Settings from 'lucide-react/dist/esm/icons/settings.js'
import Shield from 'lucide-react/dist/esm/icons/shield.js'
import ShoppingCart from 'lucide-react/dist/esm/icons/shopping-cart.js'
import Siren from 'lucide-react/dist/esm/icons/siren.js'
import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js'
import UserPlus from 'lucide-react/dist/esm/icons/user-plus.js'
import Users from 'lucide-react/dist/esm/icons/users.js'

import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar'
import { useInboxCount } from '@/features/inbox/hooks'
import { useSystemCapabilities } from '@/hooks/useSystemQueries'
import { useAuth } from '@/lib/auth'
import { workspaceHome } from '@/shared/lib/workspaceHome'
import { workspaceLinks } from '@/shared/lib/workspaceNavigation'

const icons = {
  'my-work': Stethoscope,
  'ward-board': Bed,
  triage: Siren,
  inbox: Inbox,
  patients: Users,
  schedule: Calendar,
  reception: UserPlus,
  admissions: ClipboardList,
  laboratory: FlaskConical,
  'lab-catalog': BookOpen,
  dispensing: Pill,
  stock: Package,
  procurement: ShoppingCart,
  billing: CreditCard,
  invoices: FileText,
  claims: Shield,
  prices: BookOpen,
  overview: LayoutDashboard,
  organization: FolderTree,
  staff: Users,
  setup: BookOpen,
  audit: FileSearch,
  settings: Settings,
}

const onboardingTargets = {
  'my-work': 'nav-my-work',
  patients: 'nav-patients',
}

function formatBadge(value) {
  if (!(value > 0)) return null
  return value > 99 ? '99+' : String(value)
}

// A detail page may match more than one workspace root, e.g. /billing and
// /billing/invoices. Mark only the most specific matching destination current.
function activeWorkspace(links, pathname) {
  let active = null
  let longest = 0
  for (const link of links) {
    for (const path of [link.href, ...(link.activePrefixes || [])]) {
      const match = matchPath({ path, end: false }, pathname)
      if (match && match.pathnameBase.length > longest) {
        active = link.key
        longest = match.pathnameBase.length
      }
    }
  }
  return active
}

// Export the same projection used by the UI for navigation contract tests.
// react-doctor-disable-next-line react-doctor/only-export-components
// eslint-disable-next-line react-refresh/only-export-components
export function resolveSidebarSections({ user, enabledFeatures, location }) {
  const links = workspaceLinks(user, enabledFeatures)
  if (!links.length) return []
  const active = activeWorkspace(links, location.pathname)
  const items = links.map(link => ({ ...link, active: link.key === active }))
  return [{ key: 'menu', label: 'Menu', items }]
}

function SidebarLink({ entry, badge }) {
  const Icon = icons[entry.key]
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        className="h-auto min-h-10 [&>span:last-child]:whitespace-normal [&>span:last-child]:text-clip"
        href={entry.href}
        isActive={entry.active}
        data-onboarding={onboardingTargets[entry.key]}
      >
        <Icon aria-hidden="true" />
        <span>{entry.label}</span>
        {badge && <SidebarMenuBadge className="text-inherit">{badge}</SidebarMenuBadge>}
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}

export function SidebarRenderer({ sections, badges }) {
  return sections.map(section => (
    <SidebarGroup key={section.key}>
      <SidebarGroupContent>
        <SidebarMenu>
          {section.items.map(entry => (
            <SidebarLink key={entry.key} entry={entry} badge={formatBadge(badges?.[entry.key])} />
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  ))
}

export function ChronicleNavigation() {
  const { user } = useAuth()
  const { data } = useSystemCapabilities()
  const { count } = useInboxCount()
  const links = workspaceLinks(user, data?.features)
  const home = workspaceHome(user, data?.features)
  const destination = links.find(link => link.key === 'ward-board')
    ?? links.find(link => link.href === home)
  const shortcuts = links.filter(link => link.key === 'inbox' || link === destination)
  const badge = formatBadge(count)
  return (
    <nav aria-label="Clinical navigation" className="hidden shrink-0 items-center gap-1 md:flex">
      <svg role="img" aria-label="Ossal" viewBox="0 0 1024 300.235" className="mr-2 h-5 w-auto shrink-0 ossal-reverse">
        <use href="#ossal-wordmark" />
      </svg>
      <span aria-current="page" className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-sm">
        <BookOpen aria-hidden="true" className="size-4" /> Chronicle
      </span>
      {shortcuts.map(({ key, href, label }) => {
        const Icon = icons[key]
        return (
          <Link key={key} to={href} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-2 text-sm text-white hover:bg-white/15">
            <Icon aria-hidden="true" className="size-4" />{label}
            {key === 'inbox' && badge && <span className="rounded bg-amber-100 px-1 text-xs text-amber-950">{badge}</span>}
          </Link>
        )
      })}
    </nav>
  )
}

export function AppSidebar() {
  const { user } = useAuth()
  const { count } = useInboxCount()
  const { data } = useSystemCapabilities()
  const location = useLocation()
  const sections = resolveSidebarSections({ user, enabledFeatures: data?.features, location })
  const settingsActive = Boolean(matchPath('/settings/*', location.pathname))

  return (
    <nav aria-label="Main navigation" className="flex min-h-0 flex-1 flex-col">
      <SidebarContent>
        <SidebarRenderer sections={sections} badges={{ inbox: count }} />
      </SidebarContent>
      <SidebarFooter className="px-3">
        <SidebarMenu>
          <SidebarLink entry={{ key: 'settings', label: 'Settings', href: '/settings', active: settingsActive }} />
        </SidebarMenu>
        <div className="px-3 text-xs text-muted-foreground">Ossal HMS v2.0</div>
      </SidebarFooter>
    </nav>
  )
}
