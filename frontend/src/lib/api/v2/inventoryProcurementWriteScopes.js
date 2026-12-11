import { getV2ClientScopeKey } from './client'
import { currentNetworkAuthorityScope } from './networkAccessGuard'
import { prepareWriteIntent } from './writeReplayPolicy'

const FAMILY = 'api/v2/inventory/procurement-commands'
const COMMAND_PATH = `/${FAMILY}`
const RECEIPT_PATH = /^\/api\/v2\/inventory\/procurement-commands\/([^/]+)$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function procurementIntent(body) {
  return prepareWriteIntent({ path: COMMAND_PATH, resolvedPath: COMMAND_PATH, query: {}, body }, 'POST').input
}

export function readProcurementReceipt(response, id) {
  const receipt = response?.data
  const requisition = receipt?.result?.requisition
  if (!UUID.test(id ?? '') || receipt?.client_request_id !== id
    || !UUID.test(requisition?.id ?? '') || !Number.isSafeInteger(requisition.version)
    || !Number.isFinite(Date.parse(receipt.recorded_at))
    || typeof receipt.reviewed_command?.action !== 'string') {
    throw new Error('The original procurement receipt could not be confirmed.')
  }
  const reviewedId = receipt.reviewed_command.requisition_id
  if (receipt.reviewed_command.action !== 'create' && reviewedId !== requisition.id) {
    throw new Error('The procurement receipt belongs to a different requisition.')
  }
  return receipt
}

export function classifyInventoryProcurementWriteScope(path, method) {
  if (path === COMMAND_PATH && method === 'POST') {
    return { family: FAMILY, retryTemplate: `POST ${COMMAND_PATH}`, excludeRead: true }
  }
  const id = RECEIPT_PATH.exec(path)?.[1]
  if (!UUID.test(id ?? '')) return { excludeRead: true }
  let receipt
  return {
    family: FAMILY,
    receiptRequestId: id,
    receiptMatches(response, principal) {
      if (!UUID.test(principal?.id ?? '')) return false
      try {
        receipt = readProcurementReceipt(response, id)
        return true
      } catch {
        return false
      }
    },
    receiptFingerprint(_response, digest) {
      return digest(procurementIntent({ client_request_id: id, command: receipt.reviewed_command }))
    },
  }
}

export async function inventoryProcurementRecoveryCandidate(store, origin) {
  const current = () => {
    const live = store.current()
    return origin.scope && origin.scope === live.scope && origin.activation === live.activation
      && origin.context?.authority && origin.context.authority === live.context?.authority
      && origin.context.authority === currentNetworkAuthorityScope()
      && origin.context.transport === live.context?.transport
      && origin.context.transport === getV2ClientScopeKey()
  }
  if (!current()) return null
  const familyHash = await store.digest(`family:${FAMILY}`)
  if (!current()) return null
  const candidates = store.load().entries.filter(entry => entry.scope === origin.scope && entry.family === familyHash)
  if (candidates.length !== 1 || store.active(candidates[0].id) || !UUID.test(candidates[0].uuid ?? '')) return null
  return { requestId: candidates[0].uuid, reviewId: candidates[0].id }
}
