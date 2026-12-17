import { featureRoutes } from '@/app/routes/featureRoutes'
import { canManageAppointments, canReadAppointments, schedulingPaths } from '@/features/appointments/access'
import { canOpenNoteTemplateCatalog, NOTE_TEMPLATE_CATALOG_PATH } from '@/features/clinical-notes/templateAccess'
import { canReadCatalogAdministration } from '@/features/laboratory/administration/access'
import { canReadCatalog } from '@/features/inventory/catalog/access'
import { canReadCategories } from '@/features/inventory/categories/access'
import { canReadSuppliers } from '@/features/inventory/suppliers/access'
import { canReadProcurement } from '@/features/inventory/procurement/access'
import { canReadLocations } from '@/features/inventory/locations/access'
import { canReadTransferList } from '@/features/inventory/transfers/access'
import { isOpsDashboardHost } from '@/features/ops/host'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { userCanAccess } from '@/shared/lib/access'
import { areFeaturesEnabled, canManageAccessGrants, canManageFacilityServices, canManageWardBeds, canViewWards, canOpenCarePath } from '@/shared/lib/features'

const extraChecks = new Map([
  ['/settings/feature-entitlements', canManageFacilityServices],
  ['/admin/access-grants', canManageAccessGrants],
  ['/wards', canViewWards],
  ['/wards/new', canManageWardBeds],
  [schedulingPaths.list, canReadAppointments],
  [schedulingPaths.create, canManageAppointments],
  ['/appointments/services', canReadAppointments],
  [NOTE_TEMPLATE_CATALOG_PATH, canOpenNoteTemplateCatalog],
  ['/laboratory/catalog-administration', canReadCatalogAdministration],
  ['/inventory/catalog', canReadCatalog],
  ['/inventory/categories', canReadCategories],
  ['/inventory/locations', canReadLocations],
  ['/inventory/suppliers', canReadSuppliers],
  ['/inventory/procurement', canReadProcurement],
  ['/inventory/transfers', canReadTransferList],
])

// Index concrete landing paths only. Never persist params, search strings or
// labels from the current page (which may include a patient's identity).
export const staticPages = new Map()
for (const route of featureRoutes) {
  const path = route.path.replace(/\/\*$/, '')
  if (!path.startsWith('/') || /[:*?#]/.test(path) || path === schedulingPaths.createAlias) continue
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
    rustV2Supported: route.rustV2Supported,
  })
}

export function availablePages(user, features) {
  const rust = isRustV2ApiMode()
  const pages = []
  for (const page of staticPages.values()) {
    if (!userCanAccess(user, page) || !areFeaturesEnabled(page.features, features)) continue
    if (page.path === '/system/ops' && !isOpsDashboardHost()) continue
    if (rust) {
      if (page.rustV2Supported === false) continue
      if (!canOpenCarePath(user, page.path)) continue
      const check = extraChecks.get(page.path)
      if (check && !check(user, features)) continue
    }
    pages.push(page)
  }
  return pages
}
