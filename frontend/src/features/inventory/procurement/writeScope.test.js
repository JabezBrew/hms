import { describe, expect, it } from 'vitest'
import {
  classifyInventoryProcurementWriteScope, procurementIntent,
} from '@/lib/api/v2/inventoryProcurementWriteScopes'

const id = '30400000-0000-4000-8000-000000000001'
const key = '30400000-0000-4000-8000-000000000002'
const actor = { id: '30400000-0000-4000-8000-000000000003' }
const command = { action: 'post_receipt', requisition_id: id, expected_version: 8 }

describe('procurement write scope', () => {
  it('matches only the original reviewed command and excludes current record reads from recovery', async () => {
    const post = classifyInventoryProcurementWriteScope('/api/v2/inventory/procurement-commands', 'POST')
    expect(post.retryTemplate).toBe('POST /api/v2/inventory/procurement-commands')
    expect(classifyInventoryProcurementWriteScope(`/api/v2/inventory/procurement/${id}`, 'GET').excludeRead).toBe(true)
    expect(classifyInventoryProcurementWriteScope(`/api/v2/inventory/procurement/${id}/posted-deliveries`, 'GET'))
      .toEqual({ excludeRead: true })

    const route = classifyInventoryProcurementWriteScope(`/api/v2/inventory/procurement-commands/${key}`, 'GET')
    const response = {
      data: {
        client_request_id: key,
        reviewed_command: command,
        result: { requisition: { id, version: 9, status: 'completed' } },
        recorded_at: '2026-12-10T12:00:00Z',
      },
    }
    expect(route.receiptMatches(response, actor)).toBe(true)
    expect(route.receiptFingerprint(response, value => value))
      .toBe(procurementIntent({ client_request_id: key, command }))

    const different = { data: { ...response.data, reviewed_command: { ...command, expected_version: 7 } } }
    expect(route.receiptMatches(different, actor)).toBe(true)
    expect(route.receiptFingerprint(different, value => value))
      .not.toBe(procurementIntent({ client_request_id: key, command }))

    const foreign = { data: { ...response.data, result: { requisition: { id: actor.id, version: 9 } } } }
    expect(route.receiptMatches(foreign, actor)).toBe(false)
  })
})
