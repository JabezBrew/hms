import { hashQueryValue } from '@/shared/lib/privateQueryKey'
import { validId } from '../catalog/model'

export const MAX_LINES = 100

export function validSelection(ids) {
  return ids.length <= MAX_LINES && ids.every(validId) && new Set(ids).size === ids.length
}

export const eligibleItem = row => Boolean(validId(row?.id) && row.controlled === false && !row.is_controlled
  && ['medication', 'supply'].includes(row.item_type) && row.unit?.trim() && row.name?.trim())

export const procurementKeys = {
  all: scope => ['inventory-procurement', scope],
  list: (scope, cursor) => [...procurementKeys.all(scope), 'list', cursor],
  detail: (scope, id) => [...procurementKeys.all(scope), 'detail', id],
  postedDeliveries: (scope, id, cursor) => [...procurementKeys.all(scope), 'posted-deliveries', id, hashQueryValue(cursor)],
  location: (scope, id) => [...procurementKeys.all(scope), 'location', id],
  lookup: (scope, source, term) => [...procurementKeys.all(scope), 'lookup', source, hashQueryValue(term)],
  selection: (scope, ids) => ['inventory-requisition-selection', scope, ...ids],
}

export const stages = {
  requested: ['Awaiting requisition approval', ['approve_requisition']],
  requisition_approved: ['Requisition approved', ['convert']],
  order_draft: ['Purchase order drafted', ['approve_order']],
  order_approved: ['Purchase order approved', ['mark_order_sent']],
  order_sent: ['Awaiting delivery', ['record_receipt']],
  receipt_review: ['Delivery under review', ['correct_receipt', 'reject_receipt', 'post_receipt']],
  completed: ['Stock posted', []],
}

export const actionLabels = {
  approve_requisition: 'Approve requisition',
  convert: 'Create purchase order',
  approve_order: 'Approve purchase order',
  mark_order_sent: 'Mark purchase order sent',
  record_receipt: 'Record delivery',
  correct_receipt: 'Correct reviewed delivery',
  reject_receipt: 'Reject delivery',
  post_receipt: 'Accept and post stock',
}
