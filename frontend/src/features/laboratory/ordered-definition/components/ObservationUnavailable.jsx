import { Button } from '@/components/ui/button';

export function ObservationUnavailable({ onRetry }) {
  return <section role="alert" className="space-y-3 rounded-md border border-border bg-card p-4">
    <h3 className="font-medium">Laboratory records unavailable</h3>
    <p className="text-sm text-muted-foreground">The current records could not be confirmed.</p>
    {onRetry && <Button variant="outline" size="sm" onClick={onRetry}>Refresh records</Button>}
  </section>;
}
