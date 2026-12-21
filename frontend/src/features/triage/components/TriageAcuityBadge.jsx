import { Badge } from '@/components/ui/badge';

const tone = { emergency: 'badge-chronicle-rose', urgent: 'badge-chronicle-amber', routine: 'badge-chronicle-sky' };

export function TriageAcuityBadge({ acuity }) {
  return acuity
    ? <Badge variant="outline" className={`capitalize ${tone[acuity] ?? ''}`}>{acuity}</Badge>
    : <span className="text-muted-foreground">Not recorded</span>;
}
