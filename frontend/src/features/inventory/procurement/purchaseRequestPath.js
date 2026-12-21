import { validSelection } from './model'

// Only opaque stock IDs travel between pages. Never forward an arbitrary query
// or partially accept a malformed selection from a bookmarked URL.
export function purchaseRequestPath(ids = []) {
  if (!validSelection(ids)) return null
  return '/inventory/procurement?action=create' + (ids.length ? '&items=' + ids.join(',') : '')
}
