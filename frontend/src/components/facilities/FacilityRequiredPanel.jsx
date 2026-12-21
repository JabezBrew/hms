import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export default function FacilityRequiredPanel({ className }) {
  return (
    <div className={cn("p-6", className)}>
      <Card>
        <CardContent role="alert" className="space-y-2 p-6">
          <h2 className="font-display text-2xl text-foreground">Facility unavailable</h2>
          <p className="max-w-xl text-sm text-muted-foreground">
            Ossal couldn’t confirm your facility. Sign in again. If the problem continues,
            contact your administrator.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
