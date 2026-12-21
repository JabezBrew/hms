// Keep the supplier with the full reference when scrolling to the row action.
// Only the linked purchasing workflow has quantity and value columns.
export function standaloneRecordColumns(columns, kind) {
  const receipt = kind === 'GRN';
  const status = columns.find(column => column.key === 'status');
  const date = columns.find(column => column.key === (receipt ? 'received' : 'order_date'));
  return [
    {
      key: 'number',
      header: `Supplier / ${kind} reference`,
      width: receipt ? '196px' : '300px',
      render: row => (
        <div className="grid min-w-0 gap-1">
          <span className="font-medium [overflow-wrap:anywhere]">{row.supplier_name || row.supplier || 'Supplier unavailable'}</span>
          <span className="break-all font-mono text-xs text-muted-foreground">
            {(receipt ? row.grn_number : row.po_number) || row.number || row.id}
          </span>
        </div>
      ),
    },
    {
      key: 'status',
      header: receipt ? 'Status / received' : 'Status / created',
      width: receipt ? '156px' : '190px',
      render: row => (
        <div className="grid min-w-0 justify-items-start gap-1">
          {status.render(row)}
          <div className="text-muted-foreground [&>span]:text-xs">{date.render(row)}</div>
        </div>
      ),
    },
    ...(receipt ? [{
      key: 'po',
      header: 'Purchase order',
      width: '186px',
      render: row => <span className="break-all font-mono text-xs">{row.po_number || row.purchase_order_id || '—'}</span>,
    }] : []),
    columns.find(column => column.key === 'actions'),
  ];
}
