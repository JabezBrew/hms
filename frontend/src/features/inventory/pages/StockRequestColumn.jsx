import { format, parseISO } from 'date-fns';

export function stockRequestStatus(request, fallback) {
  switch (request.stock_status ?? request.status) {
    case 'requested':
      return { label: 'Requested', bgColor: 'bg-muted', textColor: 'text-muted-foreground' };
    case 'fulfilled':
      return { label: 'Fulfilled', bgColor: 'bg-emerald-500/10', textColor: 'text-emerald-800 dark:text-emerald-300' };
    default:
      return fallback(request.status);
  }
}

export function stockRequestColumns(columns) {
  const { status, priority, items, actions } = Object.fromEntries(columns.map((column) => [column.key, column]));
  return [stockRequestColumn(), status, priority, items, stockCreatedColumn(), actions];
}

function stockRequestColumn() {
  return {
    key: 'location',
    header: 'Requesting location',
    width: '224px',
    render: (request) => (
      <div className="min-w-0">
        <p className="truncate font-medium" title={request.requesting_location_name}>
          {request.requesting_location_name || 'Location unavailable'}
        </p>
        <p className="truncate font-mono text-xs text-muted-foreground" title={request.id}>
          {request.requisition_number || request.number || `REQ-${String(request.id).slice(0, 8)}…${String(request.id).slice(-4)}`}
        </p>
      </div>
    ),
  };
}

function stockCreatedColumn() {
  return {
    key: 'created_at',
    header: 'Created',
    width: '134px',
    render: (request) => (
      <span className="text-sm text-muted-foreground">
        {request.created_at ? format(parseISO(request.created_at), 'MMM d, yyyy') : '—'}
      </span>
    ),
  };
}
