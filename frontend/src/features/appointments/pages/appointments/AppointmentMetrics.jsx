function MetricTile({ icon: Icon, label, value }) {
  return (
    <div className="min-w-0 rounded-md border border-border bg-card p-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm text-muted-foreground">{label}</p>
          <p className="mt-1 text-2xl font-semibold text-foreground">{value}</p>
        </div>
        <Icon aria-hidden="true" className="hidden size-5 shrink-0 text-muted-foreground lg:block" />
      </div>
    </div>
  );
}

export function AppointmentMetrics({
  remainingCapacity,
  sessionCount,
  sessionsIcon,
  capacityIcon,
}) {
  return (
    <section className="grid grid-cols-2 gap-3">
      <MetricTile icon={sessionsIcon} label="Today's sessions shown" value={sessionCount} />
      <MetricTile icon={capacityIcon} label="Open places shown" value={remainingCapacity} />
    </section>
  );
}
