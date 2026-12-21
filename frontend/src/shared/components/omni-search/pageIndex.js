import { featureRoutes } from '@/app/routes/featureRoutes'
import { schedulingPaths } from '@/features/appointments/access'
import { isOpsDashboardHost } from '@/features/ops/host'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { userCanAccess } from '@/shared/lib/access'
import { areFeaturesEnabled } from '@/shared/lib/features'
import { canAccessPath, canOpenWorkspace } from '@/shared/lib/workspaceAccess'
import { workspaceHome } from '@/shared/lib/workspaceHome'
import { workspaceLinks } from '@/shared/lib/workspaceNavigation'

// Redirects remain valid inbound URLs, but are not distinct search results.
const redirects = new Set([
  '/', schedulingPaths.createAlias, '/patients/create', '/patients/my-patients',
  '/dashboards/inpatient',
  '/care-areas/outpatient', '/care-areas/inpatient', '/care-areas/emergency',
])

// Index concrete landing paths only. Never persist params, search strings or
// labels from the current page (which may include a patient's identity).
export const staticPages = new Map()
for (const route of featureRoutes) {
  const path = route.path.replace(/\/\*$/, '')
  if (!path.startsWith('/') || /[:*?#]/.test(path) || redirects.has(path)) continue
  const crumbs = (route.breadcrumbs || []).map(crumb => crumb.label).filter(Boolean)
  const title = route.title?.split('|')[0].trim()
  staticPages.set(path, {
    path,
    label: crumbs.at(-1) || title || path,
    title,
    keywords: [title, ...crumbs, path].filter(Boolean),
    roles: route.roles,
    capabilities: route.capabilities,
    features: route.features,
  })
}

// The provider never requests deployment metadata just to record a recent
// destination. The dialog rechecks live workspace access before displaying it.
export function canRememberPage(user, page) {
  return isRustV2ApiMode() ? canAccessPath(user, page.path) : userCanAccess(user, page)
}

// These constant tab destinations are for live searches only. Nothing with
// a query string enters the persisted recent-page index.
function workspaceTabs(user, features, path) {
  if (path === '/patients' && canOpenWorkspace(user, '/patients/my-patients', features)) {
    return [{ path: '/patients?tab=mine', label: 'My Patients', keywords: ['my caseload', 'my charts'] }]
  }
  if (path !== '/my-work' && path !== '/dashboards/reception') return []
  const reception = path === '/dashboards/reception'
  const tabs = []
  for (const area of reception ? ['outpatient'] : ['outpatient', 'inpatient']) {
    const route = '/care-areas/' + area
    if (!canOpenWorkspace(user, route, features)) continue
    tabs.push({
      path: path + '?tab=' + (reception ? 'waiting-room' : area),
      label: reception ? 'Waiting room' : area === 'outpatient' ? 'Outpatient' : 'Inpatient',
      keywords: area === 'outpatient' ? ['opd', 'outpatients'] : ['ipd', 'inpatients'],
    })
  }
  return tabs
}

export function availablePages(user, features) {
  const rust = isRustV2ApiMode()
  const links = rust ? workspaceLinks(user, features) : []
  const labels = new Map(links.map(({ href, label }) => [href, label]))
  const home = rust ? workspaceHome(user, features) : null
  const pages = []
  for (const page of staticPages.values()) {
    if (page.path === '/system/ops' && !isOpsDashboardHost()) continue
    if (rust) {
      if (!canOpenWorkspace(user, page.path, features)) continue
      if (page.path === '/patients/find-or-register' && !canAccessPath(user, '/patients/create')) continue
    } else if (!areFeaturesEnabled(page.features, features) || !userCanAccess(user, page)) continue
    const label = labels.get(page.path)
    pages.push({
      ...page,
      ...(label && { label, title: label }),
      keywords: page.path === home ? [...page.keywords, 'home', 'dashboard'] : page.keywords,
    })
    if (rust) pages.push(...workspaceTabs(user, features, page.path))
  }
  return pages
}
