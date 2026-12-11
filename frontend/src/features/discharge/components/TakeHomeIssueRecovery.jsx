import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/button'
import { v2Api } from '@/lib/api/v2/client'
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard'
import {
  acknowledgeWriteReview,
  assertExactWriteRecoveryReviewCurrent,
  getWriteUncertaintySnapshot,
  subscribeWriteUncertainty,
  takeHomeIssueRecoveryCandidate,
} from '@/lib/api/v2/writeUncertainty'
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications'
import { readDischargeSupplyIssueReceipt } from '../issueReceipt'

const clock = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function TakeHomeIssueRecovery({ discharge, scope, onRecorded }) {
  const stages = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot)
  const capture = useScopedNotifications(scope)
  const operation = useRef(null)
  const [candidate, setCandidate] = useState(null)
  const [saved, setSaved] = useState(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    let current = true
    if (stages.entries.some((entry) => entry.operation === 'POST /api/v2/pharmacy/:workflow')) {
      takeHomeIssueRecoveryCandidate(discharge)
        .then((receipt) => { if (current) setCandidate(receipt) })
        .catch(() => { if (current) setCandidate(null) })
    }
    return () => { current = false }
  }, [stages, discharge])

  useEffect(() => () => {
    operation.current?.abort()
    operation.current = null
  }, [])

  const checkOriginal = async () => {
    if (operation.current) return
    const lease = capture()
    if (!lease.isCurrent()) return
    const controller = new AbortController()
    operation.current = controller
    const current = () => operation.current === controller && !controller.signal.aborted && lease.isCurrent()
    setPending(true)
    setSaved(null)
    setError(null)
    try {
      const expected = await takeHomeIssueRecoveryCandidate(discharge)
      if (!current()) return
      if (!expected) throw new Error('No current take-home issue reference')
      const response = await v2Api.getPharmacyDischargeSupplyIssueReceipt(
        { request_id: expected.requestId }, { signal: controller.signal },
      )
      if (!current()) return
      const receipt = readDischargeSupplyIssueReceipt(response?.data, {
        requestId: expected.requestId, actorId: currentNetworkPrincipal()?.id, discharge,
      })
      assertExactWriteRecoveryReviewCurrent(response, expected.reviewId)
      if (current()) setSaved({ receipt, response, reviewId: expected.reviewId, lease })
    } catch {
      if (current()) setError('The original take-home issue could not be confirmed. The recovery notice remains open.')
    } finally {
      if (!controller.signal.aborted && operation.current === controller) {
        operation.current = null
        setPending(false)
      }
    }
  }

  const acknowledge = async () => {
    if (operation.current || !saved?.lease.isCurrent()) return
    const controller = new AbortController()
    operation.current = controller
    const current = () => operation.current === controller && saved.lease.isCurrent()
    setPending(true)
    setError(null)
    try {
      assertExactWriteRecoveryReviewCurrent(saved.response, saved.reviewId)
      await acknowledgeWriteReview(saved.reviewId, currentNetworkPrincipal())
      if (current()) {
        setSaved(null)
        onRecorded()
      }
    } catch {
      if (current()) {
        setSaved(null)
        setError('Check the original take-home issue again before acknowledging it.')
      }
    } finally {
      if (!controller.signal.aborted && operation.current === controller) {
        operation.current = null
        setPending(false)
      }
    }
  }

  if (!stages.entries.some((entry) => entry.id === candidate?.reviewId)) return null
  const visible = saved && saved.reviewId === candidate.reviewId && saved.lease.isCurrent()
    && stages.entries.some((entry) => entry.id === saved.reviewId && entry.reviewed)
  return (
    <section className="grid gap-2 rounded-lg border p-3" aria-label="Take-home issue recovery">
      <h4 className="text-sm font-semibold">Unconfirmed take-home issue</h4>
      {visible ? (
        <>
          <p className="text-sm">
            {saved.receipt.quantity} {saved.receipt.stock_unit} issued on{' '}
            <time dateTime={saved.receipt.issued_at}>{clock.format(Date.parse(saved.receipt.issued_at))}</time>
          </p>
          <div><Button type="button" variant="outline" size="sm" disabled={pending} onClick={acknowledge}>Acknowledge original issue</Button></div>
        </>
      ) : (
        <div><Button type="button" variant="outline" size="sm" disabled={pending} onClick={checkOriginal}>Find original issue</Button></div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </section>
  )
}
