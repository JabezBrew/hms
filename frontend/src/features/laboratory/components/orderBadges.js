const NEUTRAL = 'border-border bg-muted text-muted-foreground';

const STATUS = {
  draft: { label: 'Draft', className: NEUTRAL },
  ordered: { label: 'Ordered', className: 'badge-chronicle-sky' },
  collected: { label: 'Collected', className: 'badge-chronicle-amber' },
  received: { label: 'Received', className: 'border-violet-300 bg-violet-100 text-violet-700 dark:border-violet-800 dark:bg-violet-950 dark:text-violet-300' },
  processing: { label: 'Processing', className: 'border-indigo-300 bg-indigo-100 text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950 dark:text-indigo-300' },
  completed: { label: 'Completed', className: 'badge-chronicle-emerald' },
  cancelled: { label: 'Cancelled', className: 'badge-chronicle-rose' },
};

const PRIORITY = {
  routine: { label: 'Routine', className: NEUTRAL },
  urgent: { label: 'Urgent', className: 'badge-chronicle-amber' },
  stat: { label: 'STAT', className: 'badge-chronicle-rose font-semibold' },
};

export function getLabOrderStatusConfig(status) {
  return STATUS[status] || { label: status || 'Unknown', className: NEUTRAL };
}

export function getLabOrderPriorityConfig(priority) {
  return PRIORITY[priority] || { label: priority || 'Priority unavailable', className: NEUTRAL };
}
