import { getV2ClientScopeKey } from './client'
import { currentNetworkAuthorityScope } from './networkAccessGuard'
import { prepareWriteIntent } from './writeReplayPolicy'
import {
  dischargeSupplyIssueFamily as family,
  dischargeSupplyIssueIntent,
  isReceiptId,
  readDischargeSupplyIssueReceipt,
} from '@/features/discharge/issueReceipt'

const issuePath = /^\/api\/v2\/pharmacy\/discharge-supply\/([^/]+)\/([^/]+)\/issue$/
const receiptPath = /^\/api\/v2\/pharmacy\/discharge-supply\/issue-requests\/([^/]+)$/

export function classifyDischargeSupplyIssueScope(path, method) {
  const issue = issuePath.exec(path)
  if (method === 'POST' && issue && isReceiptId(issue[1]) && isReceiptId(issue[2])) {
    return { family, retryTemplate: 'POST /api/v2/pharmacy/discharge-supply/:id/:id/issue', excludeRead: true }
  }
  const requestId = receiptPath.exec(path)?.[1]
  if (method !== 'GET' || !isReceiptId(requestId)) return { excludeRead: true }
  let original
  return {
    family,
    receiptRequestId: requestId,
    receiptMatches(envelope, principal) {
      try {
        original = readDischargeSupplyIssueReceipt(envelope?.data, { requestId, actorId: principal?.id })
        return true
      } catch {
        return false
      }
    },
    receiptFingerprint(_envelope, digest) {
      return digest(prepareWriteIntent(dischargeSupplyIssueIntent(original), 'POST').input)
    },
  }
}

export async function dischargeSupplyIssueRecoveryCandidate(store, origin, discharge) {
  const current = () => {
    const live = store.current()
    return origin.scope && origin.scope === live.scope && origin.activation === live.activation
      && origin.context?.authority && origin.context.authority === live.context?.authority
      && origin.context.authority === currentNetworkAuthorityScope()
      && origin.context.transport === live.context?.transport && origin.context.transport === getV2ClientScopeKey()
  }
  if (!current() || (discharge && !isReceiptId(discharge))) return null
  const [hash, reference] = await Promise.all([
    store.digest(`family:${family}`),
    discharge ? store.digest(`reference:${discharge.toLowerCase()}`) : null,
  ])
  if (!current()) return null
  const entries = store.load().entries.filter((entry) => entry.scope === origin.scope)
  if (entries.some((entry) => store.active(entry.id))) return null
  const candidates = entries.filter((entry) => entry.family === hash && (!reference || entry.references.includes(reference)))
  return candidates.length === 1 && isReceiptId(candidates[0].uuid)
    ? { requestId: candidates[0].uuid, reviewId: candidates[0].id }
    : null
}
