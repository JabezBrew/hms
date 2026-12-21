import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications'
import { useCreateGRN, useCreatePurchaseOrder, usePurchaseOrders, useSuppliers } from '../hooks'
import { InventoryPagination } from '../components/InventoryPagination'

// Standalone records track status. Only the procurement lifecycle stores item quantities and lots.
export function ProcurementLink() {
  return <Link className="font-medium text-primary underline underline-offset-2" to="/inventory/procurement">
    Open Procurement
  </Link>
}

const PAGE_SIZE = 50

function RecordForm({ label, placeholder, rows, query, onPage, page, initialId, describe, mutation, payload, submitLabel, success, onSuccess, onCancel, empty }) {
  const id = useId()
  const [choice, setChoice] = useState('')
  const capture = useScopedNotifications()
  // A linked receipt is restricted to that exact order. Resolve it against
  // current eligible rows even as the select's async options remount.
  const selected = rows.find(row => row.id === (initialId || choice))
  const blocked = mutation.isPending || query.isFetching || query.isError
  const submit = async event => {
    event.preventDefault()
    if (!selected || blocked) return
    const lease = capture()
    try {
      await mutation.mutateAsync(payload(selected))
      if (!lease.isCurrent()) return
      lease.success(success)
      onSuccess?.()
    } catch (error) {
      lease.error(error.message || 'Could not save this record.')
    }
  }
  return <form className="grid min-w-0 gap-3" onSubmit={submit}>
    <label htmlFor={id} className="text-sm font-medium">{label}</label>
    <Select required value={selected?.id ?? ''} onValueChange={setChoice} disabled={blocked || !rows.length}>
      <SelectTrigger id={id} className="min-h-10 w-full min-w-0 whitespace-normal text-left data-[size=default]:h-auto *:data-[slot=select-value]:line-clamp-none [overflow-wrap:anywhere]">
        <SelectValue placeholder={placeholder}>{selected && describe(selected)}</SelectValue>
      </SelectTrigger>
      <SelectContent className="max-w-[var(--radix-select-trigger-width)]">
        {rows.map(row => <SelectItem key={row.id} value={row.id} className="[overflow-wrap:anywhere]">{describe(row)}</SelectItem>)}
      </SelectContent>
    </Select>
    {query.isFetching ? <p role="status">Loading choices…</p>
      : query.isError ? <p role="alert">Could not load choices. <Button type="button" variant="link" onClick={() => query.refetch()}>Retry</Button></p>
      : !rows.length && <p role="status">{empty}</p>}
    {!initialId && (query.data?.next || page > 1) && !mutation.isPending && (
      <InventoryPagination data={query.data} page={page} pageSize={PAGE_SIZE}
        itemLabel="choices" onPageChange={next => { setChoice(''); onPage(next) }} />
    )}
    <div className="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="outline" disabled={mutation.isPending} onClick={onCancel}>Cancel</Button>
      <Button type="submit" disabled={blocked || !selected}>{submitLabel}</Button>
    </div>
  </form>
}

export function StandaloneOrderForm({ onSuccess, onCancel }) {
  const [page, setPage] = useState(1)
  const query = useSuppliers({ is_active: true, page, page_size: PAGE_SIZE })
  const mutation = useCreatePurchaseOrder()
  const rows = query.isError ? [] : (query.data?.results ?? []).filter(row => row.is_active && row.name?.trim())
  return <RecordForm label="Supplier" placeholder="Select supplier" rows={rows} query={query}
    page={page} onPage={setPage} mutation={mutation}
    describe={row => row.name} payload={row => ({ supplier_name: row.name })}
    submitLabel="Create PO" success="Supplier order record created" empty="No active suppliers found."
    onSuccess={onSuccess} onCancel={onCancel} />
}

export function StandaloneReceiptForm({ initialPOId, onSuccess, onCancel }) {
  const [page, setPage] = useState(1)
  const query = usePurchaseOrders({
    status: 'sent', page, page_size: PAGE_SIZE, ...(initialPOId && { search: initialPOId }),
  })
  const mutation = useCreateGRN()
  const rows = query.isError ? [] : (query.data?.results ?? []).filter(row =>
    row.status === 'sent' && (!initialPOId || initialPOId === row.id))
  return <RecordForm label="Sent purchase order" placeholder="Select purchase order" rows={rows} query={query}
    page={page} onPage={setPage} initialId={initialPOId} mutation={mutation}
    describe={row => `${row.supplier_name} · ${row.id}`} payload={row => ({ purchase_order_id: row.id })}
    submitLabel="Create GRN" success="Goods received note created" empty="No matching sent purchase orders. Check the order status before receiving."
    onSuccess={onSuccess} onCancel={onCancel} />
}
