import { Badge } from '@/components/ui/badge'

const STATUS_STYLES = {
  admitted: 'bg-secondary text-secondary-foreground',
  discharge_pending: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  discharged: 'bg-muted text-muted-foreground',
  awaiting_clearance: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  ready_for_activation: 'bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200',
  intake_in_progress: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200',
  completed: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200',
  cancelled: 'bg-muted text-muted-foreground',
}

const STATUS_LABELS = {
  admitted: 'Admitted',
  discharge_pending: 'Discharge pending',
  discharged: 'Discharged',
  awaiting_clearance: 'Awaiting Clearance',
  ready_for_activation: 'Ready for Activation',
  intake_in_progress: 'Intake In Progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
}

export function AdmissionStatusBadge({ status }) {
  if (!status) {
    return <Badge variant="outline">Unknown</Badge>
  }

  return (
    <Badge className={STATUS_STYLES[status] || 'bg-muted text-muted-foreground'}>
      {STATUS_LABELS[status] || status}
    </Badge>
  )
}

export function AdmissionTaskStatusBadge({ status, blocking = false }) {
  const styles = {
    pending: blocking ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200' : 'bg-muted text-muted-foreground',
    completed: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200',
    not_required: 'bg-muted text-muted-foreground',
    acknowledged_unresolved: 'bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200',
    cancelled: 'bg-muted text-muted-foreground',
  }

  const labels = {
    pending: 'Pending',
    completed: 'Completed',
    not_required: 'Not Required',
    acknowledged_unresolved: 'Acknowledged',
    cancelled: 'Cancelled',
  }

  return (
    <Badge className={styles[status] || 'bg-muted text-muted-foreground'}>
      {labels[status] || status}
    </Badge>
  )
}
