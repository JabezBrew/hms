import { apiClient, handleApiError } from '../api-client';
import { handleV2ApiError } from './v2/errors';
import { isRustV2ApiMode } from './v2/runtime';
import { getV2ClientScopeKey, v2Api } from './v2/client';
import { currentConfirmedNetworkDecision, currentNetworkAuthorityScope, networkClockCurrent } from './v2/networkAccessGuard';
import { transferPayload, transferResult, wholeQuantity } from '@/features/inventory/transfers/model';
import { markWriteResponseUncertain } from './v2/writeUncertainty';
import {
  cacheCursorForNextPage as cacheScopedCursorForNextPage,
  resolveCursorPage as resolveScopedCursorPage,
} from './v2/cursorCache';

const DAY_MS = 24 * 60 * 60 * 1000;

function unwrapV2List(response) {
  return Array.isArray(response?.data) ? response.data : [];
}

function boundedLimit(value, fallback = 25) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.min(Math.floor(parsed), 100);
}

function toNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function minorToMajor(value) {
  return toNumber(value) / 100;
}

function isAbortError(error) {
  return error?.name === 'AbortError';
}

function rustV2Unsupported(contractName) {
  return Promise.reject(new Error(`${contractName} is unavailable in Rust V2 mode.`));
}

function splitSignalParams(params = {}) {
  const { signal, ...queryParams } = params || {};
  return { queryParams, signal };
}

const inventoryCursorCache = new Map();
const INVENTORY_LIST_SCOPES = Object.freeze({
  controlledDiscrepancies: 'inventory:controlled-discrepancies',
  controlledRegisterEntries: 'inventory:controlled-register-entries',
  controlledRegisters: 'inventory:controlled-registers',
  expiryTrackers: 'inventory:expiry-trackers',
  goodsReceivedNotes: 'inventory:goods-received-notes',
  internalRequisitions: 'inventory:internal-requisitions',
  inventoryItems: 'inventory:items',
  itemMovements: 'inventory:item-movements',
  purchaseOrders: 'inventory:purchase-orders',
  requisitions: 'inventory:requisitions',
  stockMovements: 'inventory:stock-movements',
  standingOrders: 'inventory:standing-orders',
  storageLocations: 'inventory:storage-locations',
  stockTransfers: 'inventory:stock-transfers',
  suppliers: 'inventory:suppliers',
});

function resolveCursorPage(scope, params = {}) {
  return resolveScopedCursorPage(inventoryCursorCache, scope, params);
}

function cacheCursorForNextPage(scope, params, response) {
  cacheScopedCursorForNextPage(inventoryCursorCache, scope, params, response);
}

function pickEntityId(value) {
  if (value && typeof value === 'object') {
    return value.id || value.value || null;
  }
  return value || null;
}

function uuidOrNull(value) {
  const candidate = pickEntityId(value);
  if (!candidate) {
    return null;
  }
  const normalized = String(candidate).trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(normalized)
    ? normalized
    : null;
}

function positiveInteger(value, fieldName) {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${fieldName} must be greater than zero.`);
  }
  return parsed;
}

function nonNegativeInteger(value, fieldName) {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${fieldName} must be zero or greater.`);
  }
  return parsed;
}

function v2Object(response) {
  return response?.data || {};
}

function daysUntilDate(dateValue) {
  if (!dateValue) {
    return null;
  }
  const [year, month, day] = String(dateValue).split('-').map(Number);
  if (!year || !month || !day) {
    return null;
  }
  const target = Date.UTC(year, month - 1, day);
  const now = new Date();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.ceil((target - today) / DAY_MS);
}

function isExpiringWithin(batch, days) {
  const remainingDays = daysUntilDate(batch?.expires_on);
  return remainingDays !== null && remainingDays >= 0 && remainingDays <= days;
}

function adaptV2StockBatch(batch) {
  const quantity = toNumber(batch?.quantity_on_hand);
  return {
    id: batch?.item_id || batch?.id,
    batch_id: batch?.id,
    item_id: batch?.item_id,
    name: batch?.item_name || 'Inventory item',
    item_name: batch?.item_name || 'Inventory item',
    sku: batch?.batch_number || '',
    batch_number: batch?.batch_number || '',
    location_id: batch?.location_id,
    location_name: batch?.location_name,
    stock_level: quantity,
    total_stock: quantity,
    current_stock: quantity,
    quantity,
    available_quantity: quantity,
    quantity_on_hand: quantity,
    reorder_level: 0,
    shortfall: quantity <= 0 ? 1 : 0,
    expiry_date: batch?.expires_on || null,
    expires_on: batch?.expires_on || null,
    days_until_expiry: daysUntilDate(batch?.expires_on),
  };
}

function adaptV2LocationStock(row) {
  const quantity = toNumber(row?.quantity_on_hand);
  return {
    id: row?.location_id,
    item_id: row?.item_id,
    location_id: row?.location_id,
    location_name: row?.location_name || 'Storage location',
    name: row?.location_name || 'Storage location',
    quantity_on_hand: quantity,
    quantity,
    available_quantity: quantity,
    reserved_quantity: 0,
  };
}

function adaptV2StorageLocationStock(row) {
  const quantity = toNumber(row?.quantity_on_hand);
  return {
    ...row,
    id: row?.item_id,
    item: row?.item_id,
    item_id: row?.item_id,
    item_name: row?.item_name || 'Inventory item',
    name: row?.item_name || 'Inventory item',
    location_id: row?.location_id,
    location_name: row?.location_name || 'Storage location',
    quantity_on_hand: quantity,
    quantity,
    available_quantity: quantity,
    reserved_quantity: 0,
    batch_count: toNumber(row?.batch_count),
    earliest_expiry: row?.earliest_expiry || null,
    expiry_date: row?.earliest_expiry || null,
    last_received_at: row?.last_received_at || null,
  };
}

// Stock history can originate in a dispensing workflow. Keep clinical
// references and free-text dispensing notes out of the inventory cache.
function adaptV2StockMovement({ id, item_id, item_name, location_id, movement_type, quantity, balance_after, created_at }) {
  return { id, item_id, item_name, location_id, movement_type, quantity, balance_after, created_at };
}

function adaptV2ControlledEntry(entry) {
  return {
    id: entry.id,
    entry_number: entry.entry_number,
    created_at: entry.created_at,
    witness_user_id: entry.witness_user_id,
    entry_type: entry?.entry_type || entry?.movement_type,
    type: entry?.entry_type || entry?.movement_type,
    quantity: toNumber(entry?.quantity ?? entry?.quantity_delta),
    balance_before: toNumber(entry?.balance_before),
    balance_after: toNumber(entry?.balance_after),
    witness: entry?.witness_user_id || null,
  };
}

function adaptV2ControlledRegister(register) {
  const currentBalance = toNumber(register?.current_balance ?? register?.balance_after ?? register?.balance_on_hand);
  return {
    id: register.id,
    item_id: register.item_id,
    item_name: register.item_name,
    location_id: register.location_id,
    movement_type: register.movement_type,
    quantity_delta: register.quantity_delta,
    balance_after: register.balance_after,
    witness_user_id: register.witness_user_id,
    created_at: register.created_at,
    current_balance: currentBalance,
    balance_on_hand: currentBalance,
    location_name: register?.location_name || 'Storage location',
    unit_of_measure: register?.unit_of_measure || register?.unit || 'units',
    entry_count: toNumber(register?.entry_count),
    total_dispensed: toNumber(register?.total_dispensed),
    total_received: toNumber(register?.total_received),
    total_wastage: toNumber(register?.total_wastage),
    has_discrepancy: Boolean(register?.has_discrepancy),
    discrepancy_count: toNumber(register?.discrepancy_count),
  };
}

function adaptV2ControlledDiscrepancy(entry, registerId) {
  return {
    id: entry.id,
    register_entry_id: entry.register_entry_id,
    category: entry.category,
    expected_balance: entry.expected_balance,
    actual_count: entry.actual_count,
    quantity_delta: entry.quantity_delta,
    reason: entry.reason,
    status: entry.status,
    severity: entry.severity,
    created_at: entry.created_at,
    controlled_register: registerId,
    register: registerId,
    discrepancy_amount: entry.quantity_delta,
    notes: entry.reason,
  };
}

function adaptV2Requisition(requisition) {
  const status = requisition?.status === 'requested' ? 'pending' : requisition?.status;
  return {
    ...requisition,
    status,
    // Keep the server's display status distinct from the legacy approval state.
    stock_status: requisition?.status,
    requested_by_name: requisition?.requested_by_name || requisition?.created_by_name || 'Not recorded',
    items_count: toNumber(requisition?.line_count ?? requisition?.items_count),
  };
}

function adaptV2InternalRequisition(requisition) {
  const adapted = adaptV2Requisition(requisition);
  return {
    ...adapted,
    status: ['requested', 'pending'].includes(requisition?.status)
      ? 'pending_approval'
      : adapted.status,
  };
}

function adaptV2PurchaseOrder(order) {
  return {
    ...order,
    supplier: order?.supplier_name || order?.supplier || null,
    supplier_display: order?.supplier_name || order?.supplier || 'Supplier',
    po_number: order?.po_number || order?.id,
    order_date: order?.order_date || order?.created_at,
    items_count: order?.items_count ?? order?.items?.length ?? null,
  };
}

function normalizeV2GrnStatus(status) {
  if (status === 'received') {
    return 'pending_inspection';
  }
  return status;
}

function adaptV2GoodsReceivedNote(grn) {
  const status = normalizeV2GrnStatus(grn?.status);
  const receivedAt = grn?.received_at || grn?.created_at || null;
  return {
    ...grn,
    status,
    grn_number: grn?.grn_number || grn?.id,
    po_number: grn?.po_number || grn?.purchase_order_id,
    purchase_order: grn?.purchase_order_id || grn?.purchase_order || null,
    received_date: grn?.received_date || (receivedAt ? String(receivedAt).slice(0, 10) : null),
    created_at: grn?.created_at || receivedAt,
    items: Array.isArray(grn?.items) ? grn.items : [],
    grn_items: Array.isArray(grn?.grn_items) ? grn.grn_items : [],
  };
}

function adaptV2DashboardSummary(response) {
  const summary = v2Object(response);
  return {
    total_items: toNumber(summary.total_items),
    low_stock_count: toNumber(summary.low_stock_count),
    expiring_soon_count: toNumber(summary.expiring_soon_count),
    expiring_count: toNumber(summary.expiring_count),
    total_stock_value: minorToMajor(summary.total_stock_value_minor),
    total_value: minorToMajor(summary.total_value_minor),
    pending_requisitions: toNumber(summary.pending_requisitions),
    pending_grns: toNumber(summary.pending_grns),
    discrepancies: toNumber(summary.discrepancies),
  };
}

function adaptV2PaginatedList(response, params = {}, adapter = (item) => item, scope = 'default') {
  const results = Array.isArray(response?.data) ? response.data.map(adapter) : [];
  const limit = Number(response?.page?.limit || params.page_size || params.limit || results.length || 25);
  const resolvedPage = resolveCursorPage(scope, params);
  const currentPage = resolvedPage.page;
  const hasNext = Boolean(response?.page?.has_next && response?.page?.next_cursor);
  const estimatedTotal = response?.page
    ? ((currentPage - 1) * limit) + results.length + (hasNext ? 1 : 0)
    : results.length;

  cacheCursorForNextPage(scope, params, response);

  return {
    count: estimatedTotal,
    total: estimatedTotal,
    count_exact: !hasNext,
    page: currentPage,
    current_page: currentPage,
    requested_page: resolvedPage.requestedPage ?? currentPage,
    resolved_page: currentPage,
    cursor_missing: Boolean(resolvedPage.cursorMissing),
    page_size: limit,
    total_pages: hasNext ? currentPage + 1 : Math.max(1, currentPage),
    next: hasNext ? response.page.next_cursor : null,
    previous: currentPage > 1 ? String(currentPage - 1) : null,
    next_cursor: response?.page?.next_cursor || null,
    results,
  };
}

function emptyPaginatedList(params = {}) {
  return adaptV2PaginatedList({ data: [], meta: {} }, params);
}

function buildV2CursorQuery(params = {}, fallback = 25, scope = 'default') {
  const query = {};
  const { cursor } = resolveCursorPage(scope, params);
  if (cursor) {
    query.cursor = cursor;
  }
  query.limit = boundedLimit(params.limit || params.page_size, fallback);
  for (const key of [
    'search',
    'status',
    'priority',
    'supplier',
    'location_type',
    'temperature_zone',
    'requesting_location',
    'from_location',
    'to_location',
    'location',
  ]) {
    const value = params[key];
    if (value !== undefined && value !== null) {
      const normalized = String(value).trim();
      if (normalized && normalized !== 'all') {
        query[key] = normalized;
      }
    }
  }
  if (params.is_active !== undefined && params.is_active !== null && params.is_active !== '') {
    query.is_active = params.is_active === true || params.is_active === 'true' || params.is_active === '1';
  }
  for (const booleanKey of ['has_discrepancy', 'audit_due']) {
    if (params[booleanKey] !== undefined && params[booleanKey] !== null && params[booleanKey] !== '') {
      query[booleanKey] = params[booleanKey] === true || params[booleanKey] === 'true' || params[booleanKey] === '1';
    }
  }
  return query;
}

function buildV2InventoryItemsQuery(params = {}) {
  const query = {};
  if (params.search) {
    query.search = params.search;
  }
  if (params.category) {
    query.category = params.category;
  }
  if (params.location) {
    query.location = params.location;
  }
  if (params.status || params.stock_status) {
    query.status = params.status || params.stock_status;
  }
  if (params.supplier) {
    query.supplier = params.supplier;
  }
  if (params.ordering) {
    query.ordering = params.ordering;
  }
  Object.assign(query, buildV2CursorQuery(params, 24, INVENTORY_LIST_SCOPES.inventoryItems));
  return query;
}

function buildV2SuppliersQuery(params = {}) {
  const query = {};
  if (params.search) {
    query.search = String(params.search).trim();
  }
  if (params.is_active !== undefined) {
    query.is_active = params.is_active;
  }
  Object.assign(query, buildV2CursorQuery(params, 25, INVENTORY_LIST_SCOPES.suppliers));
  return query;
}

function buildV2StockRequisitionPayload(data = {}) {
  // This endpoint creates a stock request header only. Purchase lines must
  // go through the reviewed procurement command, never be silently discarded.
  if (data.items?.length || data.lines?.length) {
    throw new Error('Use Purchase requisitions to request items and quantities.');
  }
  const location = pickEntityId(data.requesting_location_id ?? data.requesting_location ?? data.location);
  if (typeof location !== 'string' || !location.trim()) throw new Error('Select a requesting location.');
  return { requesting_location_id: location.trim() };
}

function buildV2PurchaseOrderPayload(data = {}) {
  if (data.items?.length || data.lines?.length || data.requisition || data.notes || data.shipping_address || data.expected_delivery_date) {
    throw new Error('Standalone orders only save the supplier. Use Procurement for item quantities.');
  }
  const supplierName = data.supplier_name || data.supplier?.name || data.supplier || data.vendor_name;
  return {
    supplier_name: String(supplierName || '').trim(),
  };
}

function buildV2GoodsReceivedNotePayload(data = {}) {
  const orderId = pickEntityId(data.purchase_order_id ?? data.purchase_order ?? data.po);
  if (!orderId || orderId === 'none') {
    throw new Error('Select a sent purchase order before creating a goods received note.');
  }
  if (data.items?.length || data.lots?.length || data.notes || data.delivery_note_number || data.receiving_location || data.received_date) {
    throw new Error('Standalone notes only link to a purchase order. Use Procurement to record deliveries.');
  }
  return { purchase_order_id: orderId };
}

function buildV2StockTransferPayload(data = {}) {
  // This operation accepts one reviewed source. Never extract a first legacy
  // array row or fetch a unit here: the caller must have shown the exact unit.
  return transferPayload({ ...data, quantity: wholeQuantity(data.quantity) });
}

const CONTROLLED_MOVEMENT_FIELDS = new Set([
  'register', 'item_id', 'item', 'location_id', 'location',
  'quantity', 'quantity_delta', 'actual_count',
  'witness_user_id', 'witness', 'witness_id', 'signal',
]);

function buildV2ControlledMovementPayload(data = {}, movementType, direction) {
  if (Object.entries(data).some(([field, value]) => (
    !CONTROLLED_MOVEMENT_FIELDS.has(field) && value != null && value !== ''
  ))) {
    throw new Error('This register movement accepts only an item, location, quantity, and witness.');
  }
  const quantity = positiveInteger(data.quantity ?? data.quantity_delta ?? data.actual_count, 'quantity');
  return {
    item_id: pickEntityId(data.item_id ?? data.item),
    location_id: pickEntityId(data.location_id ?? data.location),
    movement_type: movementType,
    quantity_delta: direction * quantity,
    witness_user_id: uuidOrNull(data.witness_user_id ?? data.witness ?? data.witness_id),
  };
}

function buildV2ControlledCountPayload(data = {}) {
  const reason = String(data.reason || data.notes || '').trim();
  if (!reason) {
    throw new Error('Reason is required for controlled count.');
  }

  return {
    actual_count: nonNegativeInteger(data.actual_count ?? data.count, 'actual_count'),
    witness_user_id: uuidOrNull(data.witness_user_id ?? data.witness ?? data.witness_id),
    category: data.category || data.discrepancy_category || 'other',
    reason,
    notes: data.notes || null,
  };
}

/**
 * Inventory API service
 *
 * Provides endpoints for:
 * - Dashboard metrics and KPIs
 * - Storage locations (multi-location support)
 * - Inventory items and categories
 * - Stock movements and expiry tracking
 * - Batch recommendations (FEFO)
 * - Purchase requisitions
 * - Purchase orders
 * - Goods received notes (GRNs)
 * - Internal requisitions
 * - Standing orders
 * - Stock transfer requests
 * - Controlled substance operations
 * - Analytics and reporting
 */
export const inventoryApi = {
  // =========================================================================
  // Dashboard
  // =========================================================================

  /**
   * Get inventory dashboard metrics
   * @param {Object} params - Query parameters
   * @returns {Promise<Object>} Dashboard metrics (total items, low stock, expiring, value)
   */
  getDashboardMetrics: async (params = {}, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getInventoryDashboardSummary({
          query: { expiring_within_days: boundedLimit(params.days, 30) },
          signal: options.signal,
        });
        return adaptV2DashboardSummary(response);
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/analytics/dashboard/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.get(endpoint);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch dashboard metrics'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch dashboard metrics'));
    }
  },

  /**
   * Get low stock alerts
   * @param {Object} params - Query parameters
   * @param {number} params.limit - Maximum results (default: 10)
   * @returns {Promise<Array>} Items with low stock
   */
  getLowStockAlerts: async (params = {}, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const limit = boundedLimit(params.limit, 10);
        const response = await v2Api.getStockBatches({
          query: { limit },
          signal: options.signal,
        });
        const lowStockBatches = [];
        for (const batch of unwrapV2List(response)) {
          if (toNumber(batch?.quantity_on_hand) > 0) continue;
          lowStockBatches.push(adaptV2StockBatch(batch));
          if (lowStockBatches.length >= limit) break;
        }
        return lowStockBatches;
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/items/low_stock/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.get(endpoint);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch low stock alerts'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch low stock alerts'));
    }
  },

  /**
   * Get expiring items
   * @param {Object} params - Query parameters
   * @param {number} params.days - Days until expiry (default: 30)
   * @param {number} params.limit - Maximum results
   * @returns {Promise<Array>} Items expiring soon
   */
  getExpiringItems: async (params = {}, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const limit = boundedLimit(params.limit, 10);
        const days = boundedLimit(params.days, 30);
        const response = await v2Api.getStockBatches({
          query: { limit },
          signal: options.signal,
        });
        const expiringBatches = [];
        for (const batch of unwrapV2List(response)) {
          if (!isExpiringWithin(batch, days)) continue;
          expiringBatches.push(adaptV2StockBatch(batch));
          if (expiringBatches.length >= limit) break;
        }
        return expiringBatches;
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/items/expiring_soon/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.get(endpoint);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch expiring items'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch expiring items'));
    }
  },

  // =========================================================================
  // Categories
  // =========================================================================

  /**
   * Get inventory categories
   * @param {Object} params - Query parameters
   * @returns {Promise<Array>} List of categories
   */
  getCategories: async (params = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getInventoryCategories({
          signal: params.signal,
        });
        return unwrapV2List(response);
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/categories/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.get(endpoint);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch categories'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch categories'));
    }
  },

  /**
   * Get a single category by ID
   * @param {string} id - Category ID
   * @returns {Promise<Object>} Category data
   */
  getCategory: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 inventory category detail contract');
      }

      return await apiClient.get(`/inventory/categories/${id}/`, options);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch category'));
    }
  },

  /**
   * Create a new category
   * @param {Object} data - Category data
   * @returns {Promise<Object>} Created category
   */
  createCategory: async (data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 inventory category mutation contract');
      }

      return await apiClient.post('/inventory/categories/', data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to create category'));
    }
  },

  /**
   * Update a category
   * @param {string} id - Category ID
   * @param {Object} data - Category data to update
   * @returns {Promise<Object>} Updated category
   */
  updateCategory: async (id, data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 inventory category mutation contract');
      }

      return await apiClient.patch(`/inventory/categories/${id}/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to update category'));
    }
  },

  // =========================================================================
  // Suppliers
  // =========================================================================

  /**
   * Get suppliers with optional filtering
   * @param {Object} params - Query parameters
   * @returns {Promise<Object>} Paginated suppliers
   */
  getSuppliers: async (params = {}, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getInventorySuppliers({
          query: buildV2SuppliersQuery(params),
          signal: options.signal,
        });
        return adaptV2PaginatedList(response, params, (supplier) => supplier, INVENTORY_LIST_SCOPES.suppliers);
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/suppliers/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, options);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch suppliers'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch suppliers'));
    }
  },

  /**
   * Get a single supplier by ID
   * @param {string} id - Supplier ID
   * @returns {Promise<Object>} Supplier data
   */
  getSupplier: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 supplier contract');
      }

      return await apiClient.get(`/inventory/suppliers/${id}/`, options);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch supplier'));
    }
  },

  /**
   * Create a new supplier
   * @param {Object} data - Supplier data
   * @returns {Promise<Object>} Created supplier
   */
  createSupplier: async (data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 supplier contract');
      }

      return await apiClient.post('/inventory/suppliers/', data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to create supplier'));
    }
  },

  /**
   * Update a supplier
   * @param {string} id - Supplier ID
   * @param {Object} data - Supplier data to update
   * @returns {Promise<Object>} Updated supplier
   */
  updateSupplier: async (id, data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 supplier contract');
      }

      return await apiClient.patch(`/inventory/suppliers/${id}/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to update supplier'));
    }
  },

  // =========================================================================
  // Storage Locations
  // =========================================================================

  /**
   * Get storage locations with optional filtering
   * @param {Object} params - Query parameters
   * @param {string} params.location_type - Filter by type (warehouse, pharmacy, etc.)
   * @param {string} params.parent - Filter by parent location
   * @param {boolean} params.is_active - Filter by active status
   * @returns {Promise<Object>} Paginated storage locations
   */
  getStorageLocations: async (params = {}, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getStorageLocations({
          query: buildV2CursorQuery(params, 25, INVENTORY_LIST_SCOPES.storageLocations),
          signal: options.signal,
        });
        return adaptV2PaginatedList(response, params, (location) => location, INVENTORY_LIST_SCOPES.storageLocations);
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/locations/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, options);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch storage locations'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch storage locations'));
    }
  },

  /**
   * Get a single storage location by ID
   * @param {string} id - Location ID
   * @returns {Promise<Object>} Location data
   */
  getStorageLocation: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getStorageLocationById({ id }, {
          signal: options.signal,
        });
        return v2Object(response);
      }

      return await apiClient.get(`/inventory/locations/${id}/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch storage location'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch storage location'));
    }
  },

  /**
   * Get stock at a specific location
   * @param {string} id - Location ID
   * @returns {Promise<Array>} Stock items at location
   */
  getLocationStock: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getStorageLocationStock({ id }, {
          query: {
            limit: boundedLimit(options.page_size || options.limit || 25),
            ...(options.cursor ? { cursor: options.cursor } : {}),
          },
          signal: options.signal,
        });
        return unwrapV2List(response).map(adaptV2StorageLocationStock);
      }

      return await apiClient.get(`/inventory/locations/${id}/stock/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch location stock'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch location stock'));
    }
  },

  /**
   * Get locations by type
   * @param {string} type - Location type
   * @returns {Promise<Array>} Locations of specified type
   */
  getLocationsByType: async (type, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getStorageLocations({
          signal: options.signal,
        });
        return unwrapV2List(response).filter((location) => (
          location.location_type === type || location.type === type
        ));
      }

      return await apiClient.get(`/inventory/locations/by_type/?type=${type}`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch locations by type'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch locations by type'));
    }
  },

  /**
   * Create a new storage location
   * @param {Object} data - Location data
   * @returns {Promise<Object>} Created location
   */
  createStorageLocation: async (data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 storage location mutation contract');
      }

      return await apiClient.post('/inventory/locations/', data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to create storage location'));
    }
  },

  /**
   * Update a storage location
   * @param {string} id - Location ID
   * @param {Object} data - Location data to update
   * @returns {Promise<Object>} Updated location
   */
  updateStorageLocation: async (id, data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 storage location mutation contract');
      }

      return await apiClient.patch(`/inventory/locations/${id}/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to update storage location'));
    }
  },

  /**
   * Delete a storage location
   * @param {string} id - Location ID
   * @returns {Promise<void>}
   */
  deleteStorageLocation: async (id) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 storage location mutation contract');
      }

      return await apiClient.delete(`/inventory/locations/${id}/`);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to delete storage location'));
    }
  },

  // =========================================================================
  // Inventory Items
  // =========================================================================

  /**
   * Get inventory items with optional filtering and pagination
   * @param {Object} params - Query parameters
   * @param {string} params.search - Search query
   * @param {string} params.category - Filter by category ID
   * @param {string} params.supplier - Filter by supplier ID
   * @param {string} params.stock_status - Filter by status (in_stock, low_stock, out_of_stock)
   * @param {number} params.page - Page number
   * @param {number} params.page_size - Page size
   * @returns {Promise<Object>} Paginated inventory items
   */
  getInventoryItems: async (params = {}, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getInventoryItems({
          query: buildV2InventoryItemsQuery(params),
          signal: options.signal,
        });
        return adaptV2PaginatedList(response, params, (item) => item, INVENTORY_LIST_SCOPES.inventoryItems);
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/items/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, options);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch inventory items'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch inventory items'));
    }
  },

  /**
   * Get a single inventory item by ID
   * @param {string} id - Item ID
   * @returns {Promise<Object>} Item data with full details
   */
  getInventoryItem: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getInventoryItemById({ id }, {
          signal: options.signal,
        });
        return v2Object(response);
      }

      return await apiClient.get(`/inventory/items/${id}/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch inventory item'));
    }
  },

  /**
   * Get stock movements for an item
   * @param {string} id - Item ID
   * @param {Object} params - Query parameters (page, page_size)
   * @returns {Promise<Object>} Paginated stock movements
   */
  getItemMovements: async (id, params = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getInventoryItemStockMovements({ id }, {
          query: buildV2CursorQuery(params, 50, `${INVENTORY_LIST_SCOPES.itemMovements}:${id}`),
          signal: params.signal,
        });
        return adaptV2PaginatedList(response, params, adaptV2StockMovement, `${INVENTORY_LIST_SCOPES.itemMovements}:${id}`);
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/items/${id}/movements/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, { signal: params.signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch item movements'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch item movements'));
    }
  },

  /**
   * Get expiry trackers for an item
   * @param {string} id - Item ID
   * @returns {Promise<Array>} Expiry tracker entries (batches)
   */
  getItemExpiryTrackers: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getInventoryItemStockBatches({ id }, {
          query: { limit: boundedLimit(options.limit || options.page_size, 25) },
          signal: options.signal,
        });
        return unwrapV2List(response).map((batch) => ({
          ...adaptV2StockBatch(batch),
          id: batch?.id || batch?.item_id,
        }));
      }

      return await apiClient.get(`/inventory/items/${id}/expiry_trackers/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch item expiry trackers'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch item expiry trackers'));
    }
  },

  /**
   * Get stock by location for an item
   * @param {string} id - Item ID
   * @returns {Promise<Array>} Stock quantities by location
   */
  getItemStockByLocation: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getInventoryItemStockByLocation({ id }, {
          signal: options.signal,
        });
        return unwrapV2List(response).map(adaptV2LocationStock);
      }

      return await apiClient.get(`/inventory/items/${id}/stock_by_location/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch item stock by location'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch item stock by location'));
    }
  },

  /**
   * Create a new inventory item
   * @param {Object} data - Item data
   * @returns {Promise<Object>} Created item
   */
  createInventoryItem: async (data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 inventory item mutation contract');
      }

      return await apiClient.post('/inventory/items/', data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to create inventory item'));
    }
  },

  /**
   * Update an inventory item
   * @param {string} id - Item ID
   * @param {Object} data - Item data to update
   * @returns {Promise<Object>} Updated item
   */
  updateInventoryItem: async (id, data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 inventory item mutation contract');
      }

      return await apiClient.patch(`/inventory/items/${id}/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to update inventory item'));
    }
  },

  /**
   * Delete an inventory item
   * @param {string} id - Item ID
   * @returns {Promise<void>}
   */
  deleteInventoryItem: async (id) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 inventory item mutation contract');
      }

      return await apiClient.delete(`/inventory/items/${id}/`);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to delete inventory item'));
    }
  },

  // =========================================================================
  // Stock Movements
  // =========================================================================

  /**
   * Get stock movements with optional filtering
   * @param {Object} params - Query parameters
   * @param {string} params.item - Filter by item ID
   * @param {string} params.location - Filter by location ID
   * @param {string} params.movement_type - Filter by type
   * @param {string} params.start_date - Filter by start date
   * @param {string} params.end_date - Filter by end date
   * @returns {Promise<Object>} Paginated stock movements
   */
  getStockMovements: async (params = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getStockMovements({
          query: buildV2CursorQuery(params, 20, INVENTORY_LIST_SCOPES.stockMovements),
          signal: params.signal,
        });
        return adaptV2PaginatedList(response, params, adaptV2StockMovement, INVENTORY_LIST_SCOPES.stockMovements);
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/movements/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, { signal: params.signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch stock movements'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch stock movements'));
    }
  },

  /**
   * Create a stock movement
   * @param {Object} data - Movement data
   * @returns {Promise<Object>} Created movement
   */
  createStockMovement: async (data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 stock movement mutation contract');
      }

      return await apiClient.post('/inventory/movements/', data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to create stock movement'));
    }
  },

  /**
   * Bulk create stock movements
   * @param {Array} movements - Array of movement data
   * @returns {Promise<Array>} Created movements
   */
  bulkCreateStockMovements: async (movements) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 stock movement mutation contract');
      }

      return await apiClient.post('/inventory/movements/bulk_create/', { movements });
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to create stock movements'));
    }
  },

  // =========================================================================
  // Batch Recommendations (FEFO)
  // =========================================================================

  /**
   * Get batch recommendations for an item (FEFO order)
   * @param {string} itemId - Item ID
   * @param {Object} params - Query parameters
   * @param {string} params.location - Filter by location
   * @param {number} params.quantity - Required quantity
   * @returns {Promise<Array>} Batch recommendations in FEFO order
   */
  getBatchRecommendations: async (itemId, params = {}) => {
    try {
      const { queryParams, signal } = splitSignalParams(params);
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 batch recommendation contract');
      }

      const queryString = new URLSearchParams(queryParams).toString();
      const endpoint = `/inventory/batch-recommendations/item/${itemId}/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.get(endpoint, { signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch batch recommendations'));
    }
  },

  // =========================================================================
  // Stock Availability
  // =========================================================================

  /**
   * Check stock availability
   * @param {Object} params - Query parameters
   * @param {string} params.item - Item ID
   * @param {string} params.location - Location ID
   * @param {number} params.quantity - Required quantity
   * @returns {Promise<Object>} Availability status
   */
  checkStockAvailability: async (params = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 stock availability contract');
      }

      const queryString = new URLSearchParams(params).toString();
      return await apiClient.get(`/inventory/stock/check/?${queryString}`);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to check stock availability'));
    }
  },

  // =========================================================================
  // Expiry Trackers
  // =========================================================================

  /**
   * Get expiry trackers with optional filtering
   * @param {Object} params - Query parameters
   * @returns {Promise<Object>} Paginated expiry trackers
   */
  getExpiryTrackers: async (params = {}) => {
    try {
      const { queryParams, signal } = splitSignalParams(params);
      if (isRustV2ApiMode()) {
        const response = await v2Api.getStockBatches({
          query: buildV2CursorQuery(queryParams, 20, INVENTORY_LIST_SCOPES.expiryTrackers),
          signal,
        });
        return adaptV2PaginatedList(response, queryParams, adaptV2StockBatch, INVENTORY_LIST_SCOPES.expiryTrackers);
      }

      const queryString = new URLSearchParams(queryParams).toString();
      const endpoint = `/inventory/expiry-trackers/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, { signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch expiry trackers'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch expiry trackers'));
    }
  },

  /**
   * Get expired batches
   * @returns {Promise<Array>} Expired batches
   */
  getExpiredBatches: async (options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getStockBatches({
          query: { expired: true, limit: boundedLimit(options.limit || options.page_size, 20) },
          signal: options.signal,
        });
        return unwrapV2List(response).map(adaptV2StockBatch);
      }

      return await apiClient.get('/inventory/expiry-trackers/expired/');
    } catch (error) {
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch expired batches'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch expired batches'));
    }
  },

  /**
   * Get batches expiring soon
   * @param {number} days - Days threshold (default: 30)
   * @returns {Promise<Array>} Expiring batches
   */
  getExpiringSoonBatches: async (days = 30, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const thresholdDays = boundedLimit(days, 30);
        const response = await v2Api.getStockBatches({
          query: {
            expiring_within_days: thresholdDays,
            limit: boundedLimit(options.limit || options.page_size, 20),
          },
          signal: options.signal,
        });
        return unwrapV2List(response).map(adaptV2StockBatch);
      }

      return await apiClient.get(`/inventory/expiry-trackers/expiring_soon/?days=${days}`);
    } catch (error) {
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch expiring batches'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch expiring batches'));
    }
  },

  /**
   * Mark batch as consumed
   * @param {string} id - Expiry tracker ID
   * @returns {Promise<Object>} Updated tracker
   */
  markBatchAsConsumed: async (id) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 expiry tracker action contract');
      }

      return await apiClient.post(`/inventory/expiry-trackers/${id}/mark_as_consumed/`);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to mark batch as consumed'));
    }
  },

  /**
   * Mark batch as disposed
   * @param {string} id - Expiry tracker ID
   * @param {Object} data - Disposal data (reason)
   * @returns {Promise<Object>} Updated tracker
   */
  markBatchAsDisposed: async (id, data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 expiry tracker action contract');
      }

      return await apiClient.post(`/inventory/expiry-trackers/${id}/mark_as_disposed/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to mark batch as disposed'));
    }
  },

  // =========================================================================
  // Purchase Requisitions
  // =========================================================================

  /**
   * Get purchase requisitions with optional filtering
   * @param {Object} params - Query parameters
   * @param {string} params.status - Filter by status
   * @param {string} params.department - Filter by department
   * @param {string} params.priority - Filter by priority
   * @returns {Promise<Object>} Paginated requisitions
   */
  getRequisitions: async (params = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getStockRequisitions({
          query: buildV2CursorQuery(params, 20, INVENTORY_LIST_SCOPES.requisitions),
          signal: params.signal,
        });
        return adaptV2PaginatedList(response, params, adaptV2Requisition, INVENTORY_LIST_SCOPES.requisitions);
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/requisitions/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, { signal: params.signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch requisitions'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch requisitions'));
    }
  },

  /**
   * Get a single requisition by ID
   * @param {string} id - Requisition ID
   * @returns {Promise<Object>} Requisition data with items
   */
  getRequisition: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getStockRequisitionById({ id }, {
          signal: options.signal,
        });
        return adaptV2Requisition(v2Object(response));
      }

      return await apiClient.get(`/inventory/requisitions/${id}/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch requisition'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch requisition'));
    }
  },

  /**
   * Create a new requisition
   * @param {Object} data - Requisition data with items
   * @returns {Promise<Object>} Created requisition
   */
  createRequisition: async (data, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postStockRequisitions(
          buildV2StockRequisitionPayload(data),
          { signal: options.signal || data?.signal },
        );
        return adaptV2Requisition(v2Object(response));
      }

      return await apiClient.post('/inventory/requisitions/', data);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to create requisition'));
      }
      throw new Error(handleApiError(error, 'Failed to create requisition'));
    }
  },

  /**
   * Update a requisition
   * @param {string} id - Requisition ID
   * @param {Object} data - Requisition data to update
   * @returns {Promise<Object>} Updated requisition
   */
  updateRequisition: async (id, data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 stock requisition mutation contract');
      }

      return await apiClient.patch(`/inventory/requisitions/${id}/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to update requisition'));
    }
  },

  /**
   * Submit requisition for approval
   * @param {string} id - Requisition ID
   * @returns {Promise<Object>} Updated requisition
   */
  submitRequisition: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postStockRequisitionSubmit({ id }, {
          signal: options.signal,
        });
        return adaptV2Requisition(v2Object(response));
      }

      return await apiClient.post(`/inventory/requisitions/${id}/submit/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to submit requisition'));
      }
      throw new Error(handleApiError(error, 'Failed to submit requisition'));
    }
  },

  /**
   * Approve a requisition
   * @param {string} id - Requisition ID
   * @returns {Promise<Object>} Updated requisition
   */
  approveRequisition: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postStockRequisitionApprove({ id }, {
          signal: options.signal,
        });
        return adaptV2Requisition(v2Object(response));
      }

      return await apiClient.post(`/inventory/requisitions/${id}/approve/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to approve requisition'));
      }
      throw new Error(handleApiError(error, 'Failed to approve requisition'));
    }
  },

  /**
   * Reject a requisition
   * @param {string} id - Requisition ID
   * @param {Object} data - Rejection data with reason
   * @returns {Promise<Object>} Updated requisition
   */
  rejectRequisition: async (id, data, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postStockRequisitionReject(
          { id },
          { reason: data?.reason || data?.rejection_reason || '' },
          { signal: options.signal || data?.signal },
        );
        return adaptV2Requisition(v2Object(response));
      }

      return await apiClient.post(`/inventory/requisitions/${id}/reject/`, data);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to reject requisition'));
      }
      throw new Error(handleApiError(error, 'Failed to reject requisition'));
    }
  },

  /**
   * Convert requisition to purchase order
   * @param {string} id - Requisition ID
   * @param {Object} data - Conversion data (supplier)
   * @returns {Promise<Object>} Created purchase order
   */
  convertRequisitionToPO: async (id, data = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 stock requisition action contract');
      }

      return await apiClient.post(`/inventory/requisitions/${id}/convert-to-po/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to convert requisition to PO'));
    }
  },

  // =========================================================================
  // Purchase Orders
  // =========================================================================

  /**
   * Get purchase orders with optional filtering
   * @param {Object} params - Query parameters
   * @param {string} params.status - Filter by status
   * @param {string} params.supplier - Filter by supplier
   * @returns {Promise<Object>} Paginated purchase orders
   */
  getPurchaseOrders: async (params = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getPurchaseOrders({
          query: buildV2CursorQuery(params, 20, INVENTORY_LIST_SCOPES.purchaseOrders),
          signal: params.signal,
        });
        return adaptV2PaginatedList(response, params, adaptV2PurchaseOrder, INVENTORY_LIST_SCOPES.purchaseOrders);
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/purchase-orders/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, { signal: params.signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch purchase orders'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch purchase orders'));
    }
  },

  /**
   * Get a single purchase order by ID
   * @param {string} id - Purchase order ID
   * @returns {Promise<Object>} Purchase order data with items
   */
  getPurchaseOrder: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getPurchaseOrderById({ id }, {
          signal: options.signal,
        });
        return adaptV2PurchaseOrder(v2Object(response));
      }

      return await apiClient.get(`/inventory/purchase-orders/${id}/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch purchase order'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch purchase order'));
    }
  },

  /**
   * Create a new purchase order
   * @param {Object} data - Purchase order data with items
   * @returns {Promise<Object>} Created purchase order
   */
  createPurchaseOrder: async (data, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postPurchaseOrders(
          buildV2PurchaseOrderPayload(data),
          { signal: options.signal || data?.signal },
        );
        return adaptV2PurchaseOrder(v2Object(response));
      }

      return await apiClient.post('/inventory/purchase-orders/', data);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to create purchase order'));
      }
      throw new Error(handleApiError(error, 'Failed to create purchase order'));
    }
  },

  /**
   * Update a purchase order
   * @param {string} id - Purchase order ID
   * @param {Object} data - Purchase order data to update
   * @returns {Promise<Object>} Updated purchase order
   */
  updatePurchaseOrder: async (id, data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 purchase order mutation contract');
      }

      return await apiClient.patch(`/inventory/purchase-orders/${id}/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to update purchase order'));
    }
  },

  /**
   * Approve a purchase order
   * @param {string} id - Purchase order ID
   * @returns {Promise<Object>} Updated purchase order
   */
  approvePurchaseOrder: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postPurchaseOrderApprove({ id }, {
          signal: options.signal,
        });
        return adaptV2PurchaseOrder(v2Object(response));
      }

      return await apiClient.post(`/inventory/purchase-orders/${id}/approve/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to approve purchase order'));
      }
      throw new Error(handleApiError(error, 'Failed to approve purchase order'));
    }
  },

  /**
   * Send purchase order to supplier
   * @param {string} id - Purchase order ID
   * @returns {Promise<Object>} Updated purchase order
   */
  sendPurchaseOrder: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postPurchaseOrderSend({ id }, {
          signal: options.signal,
        });
        return adaptV2PurchaseOrder(v2Object(response));
      }

      return await apiClient.post(`/inventory/purchase-orders/${id}/send/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to send purchase order'));
      }
      throw new Error(handleApiError(error, 'Failed to send purchase order'));
    }
  },

  // =========================================================================
  // Goods Received Notes (GRNs)
  // =========================================================================

  /**
   * Get GRNs with optional filtering
   * @param {Object} params - Query parameters
   * @param {string} params.status - Filter by status
   * @param {string} params.purchase_order - Filter by PO
   * @returns {Promise<Object>} Paginated GRNs
   */
  getGRNs: async (params = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getGoodsReceivedNotes({
          query: buildV2CursorQuery(params, 20, INVENTORY_LIST_SCOPES.goodsReceivedNotes),
          signal: params.signal,
        });
        return adaptV2PaginatedList(response, params, adaptV2GoodsReceivedNote, INVENTORY_LIST_SCOPES.goodsReceivedNotes);
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/grns/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, { signal: params.signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch GRNs'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch GRNs'));
    }
  },

  /**
   * Get a single GRN by ID
   * @param {string} id - GRN ID
   * @returns {Promise<Object>} GRN data with items
   */
  getGRN: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getGoodsReceivedNoteById({ id }, {
          signal: options.signal,
        });
        return adaptV2GoodsReceivedNote(v2Object(response));
      }

      return await apiClient.get(`/inventory/grns/${id}/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch GRN'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch GRN'));
    }
  },

  /**
   * Create a new GRN
   * @param {Object} data - GRN data with items
   * @returns {Promise<Object>} Created GRN
   */
  createGRN: async (data, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postGoodsReceivedNotes(
          buildV2GoodsReceivedNotePayload(data),
          { signal: options.signal || data?.signal },
        );
        return adaptV2GoodsReceivedNote(v2Object(response));
      }

      return await apiClient.post('/inventory/grns/', data);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to create GRN'));
      }
      throw new Error(handleApiError(error, 'Failed to create GRN'));
    }
  },

  /**
   * Update a GRN
   * @param {string} id - GRN ID
   * @param {Object} data - GRN data to update
   * @returns {Promise<Object>} Updated GRN
   */
  updateGRN: async (id, data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 goods received note mutation contract');
      }

      return await apiClient.patch(`/inventory/grns/${id}/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to update GRN'));
    }
  },

  /**
   * Update a GRN item (quantities, batch info)
   * @param {string} grnId - GRN ID
   * @param {string} itemId - GRN item ID
   * @param {Object} data - Item data to update
   * @returns {Promise<Object>} Updated GRN item
   */
  updateGRNItem: async (grnId, itemId, data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 goods received note item mutation contract');
      }

      return await apiClient.patch(`/inventory/grns/${grnId}/items/${itemId}/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to update GRN item'));
    }
  },

  /**
   * Mark GRN as inspected
   * @param {string} id - GRN ID
   * @returns {Promise<Object>} Updated GRN
   */
  inspectGRN: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postGoodsReceivedNoteInspect({ id }, {
          signal: options.signal,
        });
        return adaptV2GoodsReceivedNote(v2Object(response));
      }

      return await apiClient.post(`/inventory/grns/${id}/inspect/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to inspect GRN'));
      }
      throw new Error(handleApiError(error, 'Failed to inspect GRN'));
    }
  },

  /**
   * Accept GRN and update inventory
   * @param {string} id - GRN ID
   * @returns {Promise<Object>} Updated GRN
   */
  acceptGRN: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postGoodsReceivedNoteAccept({ id }, {
          signal: options.signal,
        });
        return adaptV2GoodsReceivedNote(v2Object(response));
      }

      return await apiClient.post(`/inventory/grns/${id}/accept/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to accept GRN'));
      }
      throw new Error(handleApiError(error, 'Failed to accept GRN'));
    }
  },

  // =========================================================================
  // Internal Requisitions
  // =========================================================================

  /**
   * Get internal requisitions with optional filtering
   * @param {Object} params - Query parameters
   * @param {string} params.status - Filter by status
   * @param {string} params.requesting_location - Filter by requesting location
   * @returns {Promise<Object>} Paginated internal requisitions
   */
  getInternalRequisitions: async (params = {}, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getStockRequisitions({
          query: buildV2CursorQuery(params, 20, INVENTORY_LIST_SCOPES.internalRequisitions),
          signal: options.signal,
        });
        return adaptV2PaginatedList(response, params, (request) => ({ ...adaptV2Requisition(request), status: request.status }), INVENTORY_LIST_SCOPES.internalRequisitions);
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/internal-requisitions/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, options);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch internal requisitions'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch internal requisitions'));
    }
  },

  /**
   * Get a single internal requisition by ID
   * @param {string} id - Internal requisition ID
   * @returns {Promise<Object>} Internal requisition data
   */
  getInternalRequisition: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getStockRequisitionById({ id }, {
          signal: options.signal,
        });
        return adaptV2InternalRequisition(v2Object(response));
      }

      return await apiClient.get(`/inventory/internal-requisitions/${id}/`, options);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch internal requisition'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch internal requisition'));
    }
  },

  /**
   * Create a new internal requisition
   * @param {Object} data - Internal requisition data
   * @returns {Promise<Object>} Created internal requisition
   */
  createInternalRequisition: async (data, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postStockRequisitions(
          buildV2StockRequisitionPayload(data),
          { signal: options.signal || data?.signal },
        );
        return adaptV2InternalRequisition(v2Object(response));
      }

      return await apiClient.post('/inventory/internal-requisitions/', data);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to create internal requisition'));
      }
      throw new Error(handleApiError(error, 'Failed to create internal requisition'));
    }
  },

  /**
   * Submit internal requisition for approval
   * @param {string} id - Internal requisition ID
   * @returns {Promise<Object>} Updated internal requisition
   */
  submitInternalRequisition: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postStockRequisitionSubmit(
          { id },
          { signal: options.signal },
        );
        return adaptV2InternalRequisition(v2Object(response));
      }

      return await apiClient.post(`/inventory/internal-requisitions/${id}/submit/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to submit internal requisition'));
      }
      throw new Error(handleApiError(error, 'Failed to submit internal requisition'));
    }
  },

  /**
   * Approve internal requisition
   * @param {string} id - Internal requisition ID
   * @returns {Promise<Object>} Updated internal requisition
   */
  approveInternalRequisition: async (id, data = {}, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postStockRequisitionApprove(
          { id },
          { signal: options.signal || data?.signal },
        );
        return adaptV2InternalRequisition(v2Object(response));
      }

      return await apiClient.post(`/inventory/internal-requisitions/${id}/approve/`, data);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to approve internal requisition'));
      }
      throw new Error(handleApiError(error, 'Failed to approve internal requisition'));
    }
  },

  /**
   * Reject internal requisition
   * @param {string} id - Internal requisition ID
   * @param {Object} data - Rejection data with reason
   * @returns {Promise<Object>} Updated internal requisition
   */
  rejectInternalRequisition: async (id, data = {}, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postStockRequisitionReject(
          { id },
          { reason: data?.reason || data?.rejection_reason || '' },
          { signal: options.signal || data?.signal },
        );
        return adaptV2InternalRequisition(v2Object(response));
      }

      return await apiClient.post(`/inventory/internal-requisitions/${id}/reject/`, data);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to reject internal requisition'));
      }
      throw new Error(handleApiError(error, 'Failed to reject internal requisition'));
    }
  },

  /**
   * Fulfill internal requisition
   * @param {string} id - Internal requisition ID
   * @returns {Promise<Object>} Updated internal requisition
   */
  fulfillInternalRequisition: async (id, data = {}, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postStockRequisitionFulfill(
          { id },
          { signal: options.signal || data?.signal },
        );
        return adaptV2InternalRequisition(v2Object(response));
      }

      return await apiClient.post(`/inventory/internal-requisitions/${id}/fulfill/`, data);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fulfill internal requisition'));
      }
      throw new Error(handleApiError(error, 'Failed to fulfill internal requisition'));
    }
  },

  /**
   * Cancel internal requisition
   * @param {string} id - Internal requisition ID
   * @returns {Promise<Object>} Updated internal requisition
   */
  cancelInternalRequisition: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postStockRequisitionCancel(
          { id },
          { signal: options.signal },
        );
        return adaptV2InternalRequisition(v2Object(response));
      }

      return await apiClient.post(`/inventory/internal-requisitions/${id}/cancel/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to cancel internal requisition'));
      }
      throw new Error(handleApiError(error, 'Failed to cancel internal requisition'));
    }
  },

  // =========================================================================
  // Standing Orders
  // =========================================================================

  /**
   * Get standing orders with optional filtering
   * @param {Object} params - Query parameters
   * @param {boolean} params.is_active - Filter by active status
   * @returns {Promise<Object>} Paginated standing orders
   */
  getStandingOrders: async (params = {}) => {
    try {
      const { queryParams, signal } = splitSignalParams(params);
      if (isRustV2ApiMode()) {
        const response = await v2Api.getInventoryStandingOrders({
          query: buildV2CursorQuery(queryParams, 20, INVENTORY_LIST_SCOPES.standingOrders),
          signal,
        });
        return adaptV2PaginatedList(response, queryParams, (order) => order, INVENTORY_LIST_SCOPES.standingOrders);
      }

      const queryString = new URLSearchParams(queryParams).toString();
      const endpoint = `/inventory/standing-orders/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, { signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch standing orders'));
    }
  },

  /**
   * Get a single standing order by ID
   * @param {string} id - Standing order ID
   * @returns {Promise<Object>} Standing order data
   */
  getStandingOrder: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 standing order contract');
      }

      return await apiClient.get(`/inventory/standing-orders/${id}/`, options);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch standing order'));
    }
  },

  /**
   * Create a new standing order
   * @param {Object} data - Standing order data
   * @returns {Promise<Object>} Created standing order
   */
  createStandingOrder: async (data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 standing order contract');
      }

      return await apiClient.post('/inventory/standing-orders/', data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to create standing order'));
    }
  },

  /**
   * Update a standing order
   * @param {string} id - Standing order ID
   * @param {Object} data - Standing order data to update
   * @returns {Promise<Object>} Updated standing order
   */
  updateStandingOrder: async (id, data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 standing order contract');
      }

      return await apiClient.patch(`/inventory/standing-orders/${id}/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to update standing order'));
    }
  },

  /**
   * Generate requisition from standing order
   * @param {string} id - Standing order ID
   * @returns {Promise<Object>} Generated internal requisition
   */
  generateStandingOrder: async (id) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 standing order contract');
      }

      return await apiClient.post(`/inventory/standing-orders/${id}/generate/`);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to generate from standing order'));
    }
  },

  /**
   * Get standing orders due for generation
   * @returns {Promise<Array>} Due standing orders
   */
  getDueStandingOrders: async (options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return [];
      }

      return await apiClient.get('/inventory/standing-orders/due/', options);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch due standing orders'));
    }
  },

  /**
   * Process all due standing orders
   * @returns {Promise<Object>} Processing result
   */
  processDueStandingOrders: async () => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 standing order contract');
      }

      return await apiClient.post('/inventory/standing-orders/process-due/');
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to process due standing orders'));
    }
  },

  // =========================================================================
  // Stock Transfer Requests
  // =========================================================================

  /**
   * Get transfer requests with optional filtering
   * @param {Object} params - Query parameters
   * @param {string} params.status - Filter by status
   * @param {string} params.source_location - Filter by source
   * @param {string} params.destination_location - Filter by destination
   * @returns {Promise<Object>} Paginated transfer requests
   */
  getTransferRequests: async (params = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getStockTransfers({
          query: buildV2CursorQuery(params, 20, INVENTORY_LIST_SCOPES.stockTransfers),
          signal: params.signal,
        });
        return adaptV2PaginatedList(response, params, (transfer) => transfer, INVENTORY_LIST_SCOPES.stockTransfers);
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/transfer-requests/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, { signal: params.signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch transfer requests'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch transfer requests'));
    }
  },

  /**
   * Get a single transfer request by ID
   * @param {string} id - Transfer request ID
   * @returns {Promise<Object>} Transfer request data
   */
  getTransferRequest: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getStockTransferById({ id }, {
          signal: options.signal,
        });
        return v2Object(response);
      }

      return await apiClient.get(`/inventory/transfer-requests/${id}/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch transfer request'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch transfer request'));
    }
  },

  /**
   * Create a new transfer request
   * @param {Object} data - Transfer request data
   * @returns {Promise<Object>} Created transfer request
   */
  createTransferRequest: async (data, options = {}) => {
    if (isRustV2ApiMode()) {
      const payload = buildV2StockTransferPayload(data);
      const authority = currentNetworkAuthorityScope(), transport = getV2ClientScopeKey();
      const network = currentConfirmedNetworkDecision(transport, authority);
      const response = await v2Api.postStockTransfers(payload, { signal: options.signal });
      if (options.signal?.aborted || currentNetworkAuthorityScope() !== authority || getV2ClientScopeKey() !== transport || (network && !networkClockCurrent(network))) {
        // Transport success after an abandoned owner/clock is not review proof.
        // Restore the same existing attempt marker, including late aborts.
        markWriteResponseUncertain(response);
        throw new DOMException('The transfer result requires current review.', 'AbortError');
      }
      try {
        transferResult(response?.data, payload);
        return v2Object(response);
      } catch {
        // A successful transport with an invalid projection is still uncertain.
        // Keep the existing unkeyed transport barrier; never fabricate a receipt.
        markWriteResponseUncertain(response);
        throw new Error('The transfer result could not be confirmed. Review saved transfer requests before submitting another.');
      }
    }
    try {
      return await apiClient.post('/inventory/transfer-requests/', data, options);
    } catch (error) {
      if (isAbortError(error)) throw error;
      throw new Error(handleApiError(error, 'Failed to create transfer request'));
    }
  },

  /**
   * Approve a transfer request
   * @param {string} id - Transfer request ID
   * @returns {Promise<Object>} Updated transfer request
   */
  approveTransferRequest: async (id) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 stock transfer action contract');
      }

      return await apiClient.post(`/inventory/transfer-requests/${id}/approve/`);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to approve transfer request'));
    }
  },

  /**
   * Dispatch a transfer request
   * @param {string} id - Transfer request ID
   * @param {Object} data - Dispatch data (courier info, etc.)
   * @returns {Promise<Object>} Updated transfer request
   */
  dispatchTransferRequest: async (id, data = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 stock transfer action contract');
      }

      return await apiClient.post(`/inventory/transfer-requests/${id}/dispatch/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to dispatch transfer request'));
    }
  },

  /**
   * Receive a transfer request
   * @param {string} id - Transfer request ID
   * @param {Object} data - Receipt data (actual quantities, notes)
   * @returns {Promise<Object>} Updated transfer request
   */
  receiveTransferRequest: async (id, data = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 stock transfer action contract');
      }

      return await apiClient.post(`/inventory/transfer-requests/${id}/receive/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to receive transfer request'));
    }
  },

  /**
   * Cancel a transfer request
   * @param {string} id - Transfer request ID
   * @returns {Promise<Object>} Updated transfer request
   */
  cancelTransferRequest: async (id) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 stock transfer action contract');
      }

      return await apiClient.post(`/inventory/transfer-requests/${id}/cancel/`);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to cancel transfer request'));
    }
  },

  // =========================================================================
  // Controlled Substance Registers
  // =========================================================================

  /**
   * Get controlled substance registers
   * @param {Object} params - Query parameters
   * @param {string} params.location - Filter by location
   * @param {string} params.item - Filter by item
   * @returns {Promise<Object>} Paginated registers
   */
  getControlledRegisters: async (params = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getControlledSubstanceRegister({
          query: buildV2CursorQuery(params, 20, INVENTORY_LIST_SCOPES.controlledRegisters),
          signal: params.signal,
        });
        return adaptV2PaginatedList(response, params, adaptV2ControlledRegister, INVENTORY_LIST_SCOPES.controlledRegisters);
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/controlled-registers/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, { signal: params.signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch controlled registers'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch controlled registers'));
    }
  },

  /**
   * Get a single controlled substance register
   * @param {string} id - Register ID
   * @returns {Promise<Object>} Register data
   */
  getControlledRegister: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getControlledSubstanceRegisterById({ id }, {
          signal: options.signal,
        });
        return adaptV2ControlledRegister(v2Object(response));
      }

      return await apiClient.get(`/inventory/controlled-registers/${id}/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch controlled register'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch controlled register'));
    }
  },

  /**
   * Get entries for a controlled substance register
   * @param {string} id - Register ID
   * @param {Object} params - Query parameters (page, page_size)
   * @returns {Promise<Object>} Paginated entries
   */
  getControlledRegisterEntries: async (id, params = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getControlledSubstanceRegisterEntries({ id }, {
          query: buildV2CursorQuery(params, 20, `${INVENTORY_LIST_SCOPES.controlledRegisterEntries}:${id}`),
          signal: params.signal,
        });
        return adaptV2PaginatedList(response, params, adaptV2ControlledEntry, `${INVENTORY_LIST_SCOPES.controlledRegisterEntries}:${id}`);
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/controlled-registers/${id}/entries/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, { signal: params.signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch register entries'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch register entries'));
    }
  },

  /**
   * Validate register balance
   * @param {string} id - Register ID
   * @returns {Promise<Object>} Validation result
   */
  validateRegisterBalance: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getControlledSubstanceRegisterBalanceValidation({ id }, {
          signal: options.signal,
        });
        return v2Object(response);
      }

      return await apiClient.get(`/inventory/controlled-registers/${id}/validate_balance/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to validate register balance'));
      }
      throw new Error(handleApiError(error, 'Failed to validate register balance'));
    }
  },

  // =========================================================================
  // Controlled Substance Operations
  // =========================================================================

  /**
   * Dispense controlled substance
   * @param {Object} data - Dispense data
   * @param {string} data.register - Register ID
   * @param {number} data.quantity - Quantity to dispense
   * @param {string} data.patient - Patient ID
   * @param {string} data.prescription_reference - Prescription reference
   * @param {string} data.batch_number - Batch number
   * @param {string} data.witness - Witness user ID (required)
   * @returns {Promise<Object>} Created entry
   */
  dispenseControlledSubstance: async (data, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postControlledSubstanceRegister(
          buildV2ControlledMovementPayload(data, 'dispense', -1),
          { signal: options.signal || data?.signal },
        );
        return v2Object(response);
      }

      return await apiClient.post('/inventory/controlled/dispense/', data);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to dispense controlled substance'));
    }
  },

  /**
   * Record controlled substance wastage
   * @param {Object} data - Wastage data
   * @param {string} data.register - Register ID
   * @param {number} data.quantity - Quantity wasted
   * @param {string} data.reason - Wastage reason
   * @param {string} data.batch_number - Batch number
   * @param {string} data.witness - Witness user ID (required)
   * @returns {Promise<Object>} Created entry
   */
  recordControlledWastage: async (data, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.postControlledSubstanceRegister(
          buildV2ControlledMovementPayload(data, 'adjustment', -1),
          { signal: options.signal || data?.signal },
        );
        return v2Object(response);
      }

      return await apiClient.post('/inventory/controlled/wastage/', data);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to record wastage'));
    }
  },

  /**
   * Perform physical count of controlled substance
   * @param {Object} data - Count data
   * @param {string} data.register - Register ID
   * @param {number} data.actual_count - Actual count
   * @param {string} data.witness - Witness user ID (required)
   * @param {string} data.notes - Notes
   * @returns {Promise<Object>} Count result with discrepancy info
   */
  recordControlledCount: async (data, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const id = pickEntityId(data.register_id ?? data.register);
        const response = await v2Api.postControlledSubstanceRegisterCounts(
          { id },
          buildV2ControlledCountPayload(data),
          { signal: options.signal || data.signal },
        );
        return v2Object(response);
      }

      return await apiClient.post('/inventory/controlled/count/', data);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to record count'));
    }
  },

  // =========================================================================
  // Controlled Substance Discrepancies
  // =========================================================================

  /**
   * Get controlled substance discrepancies
   * @param {Object} params - Query parameters
   * @returns {Promise<Object>} Paginated discrepancies
   */
  getControlledDiscrepancies: async (params = {}, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const registerId = pickEntityId(params.register_id ?? params.register);
        if (!registerId) {
          return emptyPaginatedList(params);
        }
        const scope = `${INVENTORY_LIST_SCOPES.controlledDiscrepancies}:${options.scope || ''}:${registerId}`;
        const response = await v2Api.getControlledSubstanceDiscrepancies({
          query: { ...buildV2CursorQuery(params, 25, scope), register_id: registerId },
          signal: options.signal || params.signal,
        });
        return adaptV2PaginatedList(response, params, (entry) => adaptV2ControlledDiscrepancy(entry, registerId), scope);
      }

      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/inventory/controlled-discrepancies/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, { signal: options.signal || params.signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch discrepancies'));
    }
  },

  /**
   * Get pending discrepancies
   * @returns {Promise<Array>} Pending discrepancies
   */
  getPendingDiscrepancies: async (options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return [];
      }

      return await apiClient.get('/inventory/controlled-discrepancies/pending/', options);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch pending discrepancies'));
    }
  },

  /**
   * Resolve a discrepancy
   * @param {string} id - Discrepancy ID
   * @param {Object} data - Resolution data
   * @returns {Promise<Object>} Resolved discrepancy
   */
  resolveDiscrepancy: async (id, data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 controlled substance discrepancy action contract');
      }

      return await apiClient.post(`/inventory/controlled-discrepancies/${id}/resolve/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to resolve discrepancy'));
    }
  },

  /**
   * Escalate a discrepancy
   * @param {string} id - Discrepancy ID
   * @param {Object} data - Escalation data
   * @returns {Promise<Object>} Escalated discrepancy
   */
  escalateDiscrepancy: async (id, data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 controlled substance discrepancy action contract');
      }

      return await apiClient.post(`/inventory/controlled-discrepancies/${id}/escalate/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to escalate discrepancy'));
    }
  },

  // =========================================================================
  // Analytics
  // =========================================================================

  /**
   * Get consumption analytics
   * @param {Object} params - Query parameters
   * @param {string} params.start_date - Start date
   * @param {string} params.end_date - End date
   * @param {string} params.item - Filter by item
   * @param {string} params.category - Filter by category
   * @param {string} params.location - Filter by location
   * @param {string} params.period - Aggregation period (day, week, month)
   * @returns {Promise<Object>} Consumption analytics
   */
  getConsumptionAnalytics: async (params = {}) => {
    try {
      const { queryParams, signal } = splitSignalParams(params);
      if (isRustV2ApiMode()) {
        return {
          period: queryParams.period || '30d',
          results: [],
          total_consumption: 0,
          total_value: 0,
        };
      }

      const queryString = new URLSearchParams(queryParams).toString();
      return await apiClient.get(`/inventory/analytics/consumption/?${queryString}`, { signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch consumption analytics'));
    }
  },

  /**
   * Get ABC analysis
   * @param {Object} params - Query parameters
   * @param {string} params.period_days - Analysis period in days
   * @returns {Promise<Object>} ABC analysis data
   */
  getABCAnalysis: async (params = {}) => {
    try {
      const { queryParams, signal } = splitSignalParams(params);
      if (isRustV2ApiMode()) {
        return { period_days: queryParams.period_days || 30, results: [] };
      }

      const queryString = new URLSearchParams(queryParams).toString();
      return await apiClient.get(`/inventory/analytics/abc-analysis/?${queryString}`, { signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch ABC analysis'));
    }
  },

  /**
   * Get supplier performance metrics
   * @param {Object} params - Query parameters
   * @param {string} params.start_date - Start date
   * @param {string} params.end_date - End date
   * @param {string} params.supplier - Filter by supplier
   * @returns {Promise<Object>} Supplier performance data
   */
  getSupplierPerformance: async (params = {}) => {
    try {
      const { queryParams, signal } = splitSignalParams(params);
      if (isRustV2ApiMode()) {
        return { suppliers: [], results: [] };
      }

      const queryString = new URLSearchParams(queryParams).toString();
      return await apiClient.get(`/inventory/analytics/supplier-performance/?${queryString}`, { signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch supplier performance'));
    }
  },

  /**
   * Get expiry forecast
   * @param {Object} params - Query parameters
   * @param {number} params.days - Forecast period in days
   * @returns {Promise<Object>} Expiry forecast data
   */
  getExpiryForecast: async (params = {}) => {
    try {
      const { queryParams, signal } = splitSignalParams(params);
      if (isRustV2ApiMode()) {
        const days = boundedLimit(queryParams.days, 30);
        const response = await v2Api.getStockBatches({
          query: {
            expiring_within_days: days,
            limit: boundedLimit(queryParams.limit || queryParams.page_size, 20),
          },
          signal,
        });
        return {
          days,
          results: unwrapV2List(response).map(adaptV2StockBatch),
        };
      }

      const queryString = new URLSearchParams(queryParams).toString();
      return await apiClient.get(`/inventory/analytics/expiry-forecast/?${queryString}`, { signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch expiry forecast'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch expiry forecast'));
    }
  },

  /**
   * Get stock valuation report
   * @param {Object} params - Query parameters
   * @param {string} params.location - Filter by location
   * @param {string} params.category - Filter by category
   * @returns {Promise<Object>} Stock valuation data
   */
  getStockValuation: async (params = {}) => {
    try {
      const { queryParams, signal } = splitSignalParams(params);
      if (isRustV2ApiMode()) {
        return { total_value: 0, results: [] };
      }

      const queryString = new URLSearchParams(queryParams).toString();
      return await apiClient.get(`/inventory/analytics/stock-valuation/?${queryString}`, { signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch stock valuation'));
    }
  },

  /**
   * Get controlled substance activity report
   * @param {Object} params - Query parameters
   * @param {string} params.start_date - Start date
   * @param {string} params.end_date - End date
   * @param {string} params.register - Filter by register
   * @returns {Promise<Object>} Controlled substance activity
   */
  getControlledSubstanceReport: async (params = {}) => {
    try {
      const { queryParams, signal } = splitSignalParams(params);
      if (isRustV2ApiMode()) {
        return { results: [], total_movements: 0 };
      }

      const queryString = new URLSearchParams(queryParams).toString();
      return await apiClient.get(`/inventory/analytics/controlled-substances/?${queryString}`, { signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch controlled substance report'));
    }
  },

  // =========================================================================
  // Inventory Audits
  // =========================================================================

  /**
   * Get inventory audits
   * @param {Object} params - Query parameters
   * @returns {Promise<Object>} Paginated audits
   */
  getInventoryAudits: async (params = {}) => {
    try {
      const { queryParams, signal } = splitSignalParams(params);
      if (isRustV2ApiMode()) {
        return emptyPaginatedList(queryParams);
      }

      const queryString = new URLSearchParams(queryParams).toString();
      const endpoint = `/inventory/audits/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.getWithPagination(endpoint, { signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch inventory audits'));
    }
  },

  /**
   * Get a single inventory audit
   * @param {string} id - Audit ID
   * @returns {Promise<Object>} Audit data with items
   */
  getInventoryAudit: async (id, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 inventory audit contract');
      }

      return await apiClient.get(`/inventory/audits/${id}/`, options);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new Error(handleApiError(error, 'Failed to fetch inventory audit'));
    }
  },

  /**
   * Create a new inventory audit
   * @param {Object} data - Audit data
   * @returns {Promise<Object>} Created audit
   */
  createInventoryAudit: async (data) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 inventory audit contract');
      }

      return await apiClient.post('/inventory/audits/', data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to create inventory audit'));
    }
  },

  /**
   * Complete an inventory audit
   * @param {string} id - Audit ID
   * @returns {Promise<Object>} Completed audit
   */
  completeInventoryAudit: async (id) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 inventory audit contract');
      }

      return await apiClient.post(`/inventory/audits/${id}/complete_audit/`);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to complete audit'));
    }
  },

  /**
   * Cancel an inventory audit
   * @param {string} id - Audit ID
   * @returns {Promise<Object>} Cancelled audit
   */
  cancelInventoryAudit: async (id) => {
    try {
      if (isRustV2ApiMode()) {
        return rustV2Unsupported('/api/v2 inventory audit contract');
      }

      return await apiClient.post(`/inventory/audits/${id}/cancel_audit/`);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to cancel audit'));
    }
  },

  // =========================================================================
  // Location Stock
  // =========================================================================

  /**
   * Get stock by item across all locations
   * @param {string} itemId - Item ID
   * @returns {Promise<Array>} Stock by location
   */
  getStockByItemLocation: async (itemId, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return await inventoryApi.getItemStockByLocation(itemId, options);
      }

      return await apiClient.get(`/inventory/location-stock/item/${itemId}/by-location/`);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch stock by location'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch stock by location'));
    }
  },
};
