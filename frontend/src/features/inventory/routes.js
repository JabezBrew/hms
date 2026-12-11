import { lazy } from 'react'
import { ROUTE_LAYOUTS, SIDEBARS } from '@/app/routes/routeTypes'
import { ROLE_GROUPS } from '@/shared/constants/roles'
import { transferRouteAccess } from './transfers/access'
import { categoryRouteAccess } from './categories/access'
import { supplierRouteAccess } from './suppliers/access'
import { catalogRouteAccess } from './catalog/access'
import { procurementRouteAccess } from './procurement/access'
import { storageLocationRouteAccess } from './locations/access'

const InventorySupplierPage = lazy(() => import('./suppliers/InventorySupplierPage'))
const InventoryCategoryPage = lazy(() => import('./categories/InventoryCategoryPage'))
const InventoryCatalogPage = lazy(() => import('./catalog/InventoryCatalogPage'))
const InventoryDashboardPage = lazy(() => import('./pages/InventoryDashboardPage'))
const ItemsPage = lazy(() => import('./pages/ItemsPage'))
const ItemDetailPage = lazy(() => import('./pages/ItemDetailPage'))
const LocationsPage = lazy(() => import('./locations/StorageLocationRoute'))
const RequisitionsPage = lazy(() => import('./pages/RequisitionsPage'))
const RequisitionDetailPage = lazy(() => import('./pages/RequisitionDetailPage'))
const PurchaseOrdersPage = lazy(() => import('./pages/PurchaseOrdersPage'))
const PurchaseOrderDetailPage = lazy(() => import('./pages/PurchaseOrderDetailPage'))
const ProcurementPage = lazy(() => import('./procurement/ProcurementPage'))
const GRNsPage = lazy(() => import('./pages/GRNsPage'))
const GRNDetailPage = lazy(() => import('./pages/GRNDetailPage'))
const InternalRequisitionsPage = lazy(() => import('./pages/InternalRequisitionsPage'))
const StandingOrdersPage = lazy(() => import('./pages/StandingOrdersPage'))
const TransferRequestsPage = lazy(() => import('./transfers/TransferRoute'))
const ControlledSubstancesPage = lazy(() => import('./pages/ControlledSubstancesPage'))
const ControlledRegisterDetailPage = lazy(() => import('./pages/ControlledRegisterDetailPage'))
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage'))

const INVENTORY_BREADCRUMB = { label: 'Inventory', path: '/inventory' }

export const inventoryRoutes = [
  {
    path: '/inventory/suppliers/*',
    component: InventorySupplierPage,
    ...supplierRouteAccess(),
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Inventory Suppliers | Hospital Management System',
    breadcrumbs: [INVENTORY_BREADCRUMB, { label: 'Suppliers', path: '/inventory/suppliers' }],
  },
  {
    path: '/inventory/categories/*',
    component: InventoryCategoryPage,
    ...categoryRouteAccess(),
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Inventory Categories | Hospital Management System',
    breadcrumbs: [INVENTORY_BREADCRUMB, { label: 'Categories', path: '/inventory/categories' }],
  },
  {
    path: '/inventory/catalog/*',
    component: InventoryCatalogPage,
    ...catalogRouteAccess(),
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Inventory Catalog | Hospital Management System',
    breadcrumbs: [INVENTORY_BREADCRUMB, { label: 'Catalog', path: '/inventory/catalog' }],
  },
  {
    path: '/inventory',
    component: InventoryDashboardPage,
    roles: ROLE_GROUPS.INVENTORY,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Inventory Dashboard | Hospital Management System',
    breadcrumbs: [INVENTORY_BREADCRUMB],
  },
  {
    path: '/inventory/items',
    component: ItemsPage,
    roles: ROLE_GROUPS.INVENTORY,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Inventory Items | Hospital Management System',
    breadcrumbs: [INVENTORY_BREADCRUMB, { label: 'Items', path: '/inventory/items' }],
  },
  {
    path: '/inventory/items/:id',
    component: ItemDetailPage,
    roles: ROLE_GROUPS.INVENTORY,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Inventory Item | Hospital Management System',
    breadcrumbs: [
      INVENTORY_BREADCRUMB,
      { label: 'Items', path: '/inventory/items' },
      { label: 'Item', path: '/inventory/items/:id' },
    ],
  },
  {
    path: '/inventory/locations',
    component: LocationsPage,
    ...storageLocationRouteAccess(),
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Inventory Locations | Hospital Management System',
    breadcrumbs: [INVENTORY_BREADCRUMB, { label: 'Locations', path: '/inventory/locations' }],
  },
  {
    path: '/inventory/requisitions',
    component: RequisitionsPage,
    roles: ROLE_GROUPS.INVENTORY,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Inventory Requisitions | Hospital Management System',
    breadcrumbs: [INVENTORY_BREADCRUMB, { label: 'Requisitions', path: '/inventory/requisitions' }],
  },
  {
    path: '/inventory/requisitions/:id',
    component: RequisitionDetailPage,
    roles: ROLE_GROUPS.INVENTORY,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Requisition Details | Hospital Management System',
    breadcrumbs: [
      INVENTORY_BREADCRUMB,
      { label: 'Requisitions', path: '/inventory/requisitions' },
      { label: 'Requisition', path: '/inventory/requisitions/:id' },
    ],
  },
  {
    path: '/inventory/procurement/*',
    component: ProcurementPage,
    ...procurementRouteAccess(),
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Inventory Procurement | Hospital Management System',
    breadcrumbs: [INVENTORY_BREADCRUMB, { label: 'Procurement', path: '/inventory/procurement' }],
  },
  {
    path: '/inventory/purchase-orders',
    component: PurchaseOrdersPage,
    roles: ROLE_GROUPS.INVENTORY,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Purchase Orders | Hospital Management System',
    breadcrumbs: [INVENTORY_BREADCRUMB, { label: 'Purchase Orders', path: '/inventory/purchase-orders' }],
  },
  {
    path: '/inventory/purchase-orders/:id',
    component: PurchaseOrderDetailPage,
    roles: ROLE_GROUPS.INVENTORY,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Purchase Order Details | Hospital Management System',
    breadcrumbs: [
      INVENTORY_BREADCRUMB,
      { label: 'Purchase Orders', path: '/inventory/purchase-orders' },
      { label: 'Purchase Order', path: '/inventory/purchase-orders/:id' },
    ],
  },
  {
    path: '/inventory/grns',
    component: GRNsPage,
    roles: ROLE_GROUPS.INVENTORY,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Goods Received Notes | Hospital Management System',
    breadcrumbs: [INVENTORY_BREADCRUMB, { label: 'GRNs', path: '/inventory/grns' }],
  },
  {
    path: '/inventory/grns/:id',
    component: GRNDetailPage,
    roles: ROLE_GROUPS.INVENTORY,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'GRN Details | Hospital Management System',
    breadcrumbs: [
      INVENTORY_BREADCRUMB,
      { label: 'GRNs', path: '/inventory/grns' },
      { label: 'GRN', path: '/inventory/grns/:id' },
    ],
  },
  {
    path: '/inventory/internal-requisitions',
    component: InternalRequisitionsPage,
    roles: ROLE_GROUPS.INVENTORY,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Internal Requisitions | Hospital Management System',
    breadcrumbs: [INVENTORY_BREADCRUMB, { label: 'Internal Requisitions', path: '/inventory/internal-requisitions' }],
  },
  {
    path: '/inventory/standing-orders',
    component: StandingOrdersPage,
    roles: ROLE_GROUPS.INVENTORY,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Standing Orders | Hospital Management System',
    breadcrumbs: [INVENTORY_BREADCRUMB, { label: 'Standing Orders', path: '/inventory/standing-orders' }],
  },
  {
    path: '/inventory/transfers',
    component: TransferRequestsPage,
    ...transferRouteAccess(),
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Transfer Requests | Hospital Management System',
    breadcrumbs: [INVENTORY_BREADCRUMB, { label: 'Transfers', path: '/inventory/transfers' }],
  },
  {
    path: '/inventory/controlled',
    component: ControlledSubstancesPage,
    roles: ROLE_GROUPS.INVENTORY,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Controlled Substances | Hospital Management System',
    breadcrumbs: [INVENTORY_BREADCRUMB, { label: 'Controlled Substances', path: '/inventory/controlled' }],
  },
  {
    path: '/inventory/controlled/:id',
    component: ControlledRegisterDetailPage,
    roles: ROLE_GROUPS.INVENTORY,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Controlled Register | Hospital Management System',
    breadcrumbs: [
      INVENTORY_BREADCRUMB,
      { label: 'Controlled Substances', path: '/inventory/controlled' },
      { label: 'Register', path: '/inventory/controlled/:id' },
    ],
  },
  {
    path: '/inventory/analytics',
    component: AnalyticsPage,
    roles: ROLE_GROUPS.INVENTORY,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.INVENTORY,
    title: 'Inventory Analytics | Hospital Management System',
    breadcrumbs: [INVENTORY_BREADCRUMB, { label: 'Analytics', path: '/inventory/analytics' }],
  },
]
