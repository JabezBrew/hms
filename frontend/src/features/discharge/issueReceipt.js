export const dischargeSupplyIssueFamily = 'api/v2/pharmacy/discharge-supply-issue'
export const dischargeSupplyIssueRoute = '/api/v2/pharmacy/discharge-supply/{discharge_case_id}/{prescription_id}/issue'

export const isReceiptId = (value) => typeof value === 'string'
  && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)

export function readDischargeSupplyIssueReceipt(value, { requestId, actorId, discharge } = {}) {
  if (!['id', 'client_request_id', 'order_id', 'location_id', 'prescription_id', 'discharge_case_id', 'issued_by_user_id'].every((key) => isReceiptId(value?.[key]))
    || value.client_request_id !== requestId || value.issued_by_user_id !== actorId
    || (discharge && value.discharge_case_id !== discharge)
    || !Number.isSafeInteger(value.quantity) || value.quantity < 1
    || typeof value.stock_unit !== 'string' || !value.stock_unit.trim() || value.stock_unit.length > 100
    || typeof value.issued_at !== 'string' || !Number.isFinite(Date.parse(value.issued_at))
    || value.replayed !== true) {
    throw new Error('The original take-home issue receipt could not be confirmed.')
  }
  return value
}

export function dischargeSupplyIssueIntent(receipt) {
  const resolvedPath = dischargeSupplyIssueRoute
    .replace('{discharge_case_id}', receipt.discharge_case_id)
    .replace('{prescription_id}', receipt.prescription_id)
  return {
    path: dischargeSupplyIssueRoute,
    resolvedPath,
    query: {},
    body: {
      client_request_id: receipt.client_request_id,
      location_id: receipt.location_id,
      order_id: receipt.order_id,
      expected_stock_unit: receipt.stock_unit,
      quantity: receipt.quantity,
    },
  }
}
