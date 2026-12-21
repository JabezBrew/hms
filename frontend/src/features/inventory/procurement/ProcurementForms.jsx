import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useDebounce } from '@/hooks/use-debounce'
import { v2Api } from '@/lib/api/v2/client'
import { validId } from '../catalog/model'
import { MAX_LINES } from './useRequisitionSelection'
import { actionLabels, eligibleItem, procurementKeys } from './model'

const lineFor = (item, quantity) => ({
  item_id: item.id, name: item.name, sku: item.sku, expected_unit: item.unit, quantity,
})
const validQuantity = value => Number.isSafeInteger(Number(value)) && Number(value) > 0
const lookupOperations = {
  Item: 'getInventoryItems',
  Location: 'getStorageLocations',
  Supplier: 'getInventorySuppliers',
}

function Lookup({ label, source, scope, selected, onChange }) {
  const id = useId()
  const [search, setSearch] = useState('')
  const term = useDebounce(search.trim(), 250)
  const filters = source === 'Item' ? { status: 'active' }
    : source === 'Supplier' ? { is_active: true } : {}
  const query = useQuery({
    queryKey: procurementKeys.lookup(scope, source, term),
    queryFn: ({ signal }) => v2Api[lookupOperations[source]]({
      signal, query: { search: term, limit: 25, ...filters },
    }),
    retry: false,
  })
  const rows = query.isError ? [] : (query.data?.data ?? [])
  const options = source === 'Item'
    ? rows.filter(eligibleItem)
    : rows
  return <div className="grid min-w-0 grid-cols-1 content-start gap-2 text-sm">
    <label className="font-medium" htmlFor={`${id}-query`}>Find {label.toLowerCase()}</label>
    <Input id={`${id}-query`} type="search" value={search} onChange={event => {
      setSearch(event.target.value)
      if (selected) onChange(undefined)
    }} onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }} />
    <label className="font-medium" htmlFor={id}>{label}</label>
    <select
      id={id}
      className="min-h-10 w-full min-w-0 rounded-md border bg-background px-2 text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      value={selected?.id ?? ''}
      disabled={term !== search.trim() || query.isFetching || query.isError}
      onChange={event => onChange(options.find(row => row.id === event.target.value))}
    >
      <option value="">Select {label.toLowerCase()}</option>
      {selected && !options.some(row => row.id === selected.id) &&
        <option value={selected.id}>{selected.name}</option>}
      {options.map(row => <option key={row.id} value={row.id}>{row.name}{row.code && ` (${row.code})`}</option>)}
    </select>
    {query.isError && <p role="alert">Could not load {label.toLowerCase()} choices.</p>}
    {query.isSuccess && !query.isFetching && !options.length && <p role="status">No matching {label.toLowerCase()} choices.</p>}
  </div>
}

function LineList({ lines, onRemove, onQuantity }) {
  if (!lines.length) return null
  return <ul className="grid gap-2">
    {lines.map(line => <li key={line.item_id} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border px-3 py-2">
      <span className="min-w-0 break-words">{line.name} {line.sku && `(${line.sku})`}</span>
      <label className="flex flex-wrap items-center gap-2">
        <Input aria-label={`Quantity for ${line.name}`} className="w-24" type="number" required min="1" step="1"
          value={line.quantity} onChange={event => onQuantity(line.item_id, event.target.value)} />
        {line.expected_unit}
      </label>
      <Button type="button" variant="outline" size="sm" onClick={() => onRemove(line.item_id)} aria-label={`Remove ${line.name}`}>Remove</Button>
    </li>)}
  </ul>
}

export function RequisitionForm({ selection, ...props }) {
  if (!selection) return <RequisitionEditor {...props} />
  const ids = selection.split(',')
  if (ids.length > MAX_LINES || !ids.every(validId) || new Set(ids).size !== ids.length) {
    return <SelectionError onClose={props.onClose} />
  }
  return <SelectedRequisition ids={ids} {...props} />
}

function SelectionError({ onClose }) {
  return <div className="grid justify-items-start gap-2">
    <p role="alert">Check your selection in Inventory Items. Choose up to {MAX_LINES} different active, non-controlled medications or supplies.</p>
    <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
  </div>
}

function SelectedRequisition({ ids, ...props }) {
  // A detail-page shortcut may have no cached selection. Refresh one item
  // only. Never fan out a bulk lookup or silently drop missing lines.
  const query = useQuery({
    queryKey: procurementKeys.selection(props.scope, ids),
    queryFn: async ({ signal }) => {
      if (ids.length !== 1) throw new Error('Reselect these items in Inventory Items.')
      const response = await v2Api.getInventoryItemById({ id: ids[0] }, { signal })
      return [response.data]
    },
    staleTime: Infinity, gcTime: 0, retry: false,
  })
  if (query.isPending) return <p role="status">Loading selected items…</p>
  if (query.isError || query.data.length !== ids.length ||
      !query.data.every((row, index) => row?.id === ids[index] && eligibleItem(row))) {
    return <SelectionError onClose={props.onClose} />
  }
  return <RequisitionEditor initialItems={query.data} {...props} />
}

function RequisitionEditor({ scope, blocked, onSubmit, onClose, initialItems = [] }) {
  const quantityId = useId()
  const [location, setLocation] = useState()
  const [item, setItem] = useState()
  const [quantity, setQuantity] = useState('')
  const [lines, setLines] = useState(() => initialItems.map(row => lineFor(row, 1)))
  const units = Number(quantity)
  const canAdd = item && validQuantity(units)
    && lines.length < MAX_LINES && !lines.some(line => line.item_id === item.id)
  const ready = validId(location?.id) && lines.length > 0 && !item && !quantity
    && lines.every(line => validQuantity(line.quantity))
  const addLine = () => {
    if (!canAdd) return
    setLines([...lines, lineFor(item, units)])
    setItem(undefined)
    setQuantity('')
  }
  return <form className="grid min-w-0 grid-cols-1 gap-4 rounded-xl border bg-card p-4 text-sm" onSubmit={event => {
    event.preventDefault()
    if (!blocked && ready) {
      onSubmit({ action: 'create', requesting_location_id: location.id, lines: lines.map(({ item_id, expected_unit, quantity }) => ({ item_id, expected_unit, quantity: Number(quantity) })) })
    }
  }}>
    <fieldset className="grid min-w-0 grid-cols-1 gap-4" disabled={blocked}>
      <legend className="mb-3 text-lg font-semibold">New purchase requisition</legend>
      <Lookup label="Requesting location" source="Location" scope={scope} selected={location} onChange={setLocation} />
      <div className="grid min-w-0 grid-cols-1 gap-3 border-y py-4 @[34rem]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Lookup label="Item" source="Item" scope={scope} selected={item} onChange={setItem} />
        <div className="grid min-w-0 content-start gap-2">
          <label htmlFor={quantityId}>{item ? `Quantity (${item.unit})` : 'Quantity'}</label>
          <Input id={quantityId} type="number" min="1" step="1" value={quantity} onChange={event => setQuantity(event.target.value)} />
          <Button type="button" variant="outline" onClick={addLine} disabled={!canAdd}>Add item</Button>
        </div>
      </div>
      {(item || quantity) && <p role="status">{lines.some(line => line.item_id === item?.id)
        ? 'This item is already listed. Clear the item selection and update its quantity below.'
        : 'Add this item or clear both the item and quantity before submitting.'}</p>}
      <LineList lines={lines} onRemove={id => setLines(lines.filter(line => line.item_id !== id))}
        onQuantity={(id, next) => setLines(lines.map(line => line.item_id === id ? { ...line, quantity: next } : line))} />
      {!location && <p className="text-sm text-muted-foreground">Select the requesting location before submitting.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!ready}>Submit requisition</Button>
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
      </div>
    </fieldset>
  </form>
}

function initialLots(record, action) {
  const previous = new Map(action === 'correct_receipt'
    ? record.receipt?.lots.map(lot => [lot.item_id, lot]) : [])
  return Object.fromEntries(record.lines.map(line => {
    const saved = previous.get(line.item_id)
    return [line.item_id, {
      included: Boolean(saved), batch_number: saved?.batch_number ?? '',
      expires_on: saved?.expires_on ?? '', quantity_received: saved?.quantity_received ?? '',
    }]
  }))
}

export function ProcurementActionForm({ record, action, scope, blocked, onSubmit, onClose }) {
  const reasonId = useId()
  const [supplier, setSupplier] = useState()
  const [location, setLocation] = useState()
  const [reason, setReason] = useState('')
  const [lots, setLots] = useState(() => initialLots(record, action))
  const editsLots = action === 'record_receipt' || action === 'correct_receipt'
  const remaining = new Map(record.delivery_progress?.map(line => [line.item_id, line.remaining_quantity]))
  const includedLots = Object.entries(lots).filter(([, lot]) => lot.included)
  const lotsReady = includedLots.length > 0 && includedLots.every(([id, lot]) => {
    const quantity = Number(lot.quantity_received)
    return lot.batch_number.trim() && Number.isSafeInteger(quantity)
      && quantity > 0 && quantity <= remaining.get(id)
  })
  const ready = action === 'convert' ? Boolean(supplier && location)
    : action === 'reject_receipt' ? Boolean(reason.trim())
      : !editsLots || lotsReady
  const setLotField = (key, field, value) => setLots(current => ({
    ...current,
    [key]: { ...current[key], [field]: value },
  }))
  const submit = (event) => {
    event.preventDefault()
    if (!ready || blocked) return
    const details = action === 'convert' ? { supplier_id: supplier.id, delivery_location_id: location.id }
      : action === 'reject_receipt' ? { reason }
        : editsLots ? { lots: includedLots.map(([id, lot]) => ({
            item_id: id, batch_number: lot.batch_number, expires_on: lot.expires_on || null,
            quantity_received: Number(lot.quantity_received),
          })) } : {}
    onSubmit({ action, requisition_id: record.requisition.id, expected_version: record.requisition.version, ...details })
  }
  return <form onSubmit={submit} className="grid min-w-0 grid-cols-1 gap-4 rounded-xl border bg-card p-4 text-sm">
    <fieldset disabled={blocked} className="grid min-w-0 gap-4">
      <legend className="mb-3 text-lg font-semibold">{actionLabels[action]}</legend>
      {action === 'convert' && <div className="grid min-w-0 grid-cols-1 gap-4 @[34rem]:grid-cols-2">
        <Lookup label="Supplier" source="Supplier" scope={scope} selected={supplier} onChange={setSupplier} />
        <Lookup label="Delivery location" source="Location" scope={scope} selected={location} onChange={setLocation} />
      </div>}
      {editsLots && record.lines.filter(line => remaining.get(line.item_id) > 0).map(line => {
        const lot = lots[line.item_id]
        const id = `${reasonId}-${line.item_id}`
        const outstanding = remaining.get(line.item_id)
        return <div className="grid min-w-0 gap-3 rounded-md border p-3" key={line.item_id}>
          <div className="flex flex-wrap items-center gap-2">
            <Checkbox id={id} checked={lot.included} onCheckedChange={checked => setLotField(line.item_id, 'included', checked === true)} />
            <label htmlFor={id} className="break-words font-medium">{line.item_name}</label>
            <span className="text-sm text-muted-foreground">{outstanding} {line.unit} remaining</span>
          </div>
          {lot.included && <div className="grid min-w-0 grid-cols-1 gap-3 @[44rem]:grid-cols-3">
            <label className="grid gap-2">Batch number
              <Input required maxLength={120} value={lot.batch_number} onChange={event => setLotField(line.item_id, 'batch_number', event.target.value)} />
            </label>
            <label className="grid gap-2">Expiry date
              <Input type="date" value={lot.expires_on} onChange={event => setLotField(line.item_id, 'expires_on', event.target.value)} />
            </label>
            <label className="grid gap-2">Quantity received
              <Input required type="number" min="1" max={outstanding} step="1" value={lot.quantity_received} onChange={event => setLotField(line.item_id, 'quantity_received', event.target.value)} />
            </label>
          </div>}
        </div>
      })}
      {action === 'reject_receipt' && <div className="grid gap-2">
        <label htmlFor={reasonId}>Rejection reason</label>
        <Textarea id={reasonId} required maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} />
      </div>}
      {action === 'post_receipt' && <p>Post the reviewed quantities and lots to the delivery location shown above.</p>}
      {action === 'mark_order_sent' && <p>Confirm the purchase order has been sent to the supplier.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!ready}>Confirm</Button>
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
      </div>
    </fieldset>
  </form>
}
