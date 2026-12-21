function MetricTile({ icon: Icon, label, value }) {
  return (
    <div className="flex min-w-0 items-center gap-2 px-3 py-2">
      <Icon aria-hidden="true" className="hidden size-4 shrink-0 text-muted-foreground @lg:block" />
      <dt className="text-sm leading-tight text-muted-foreground">{label}</dt>
      <dd className="ms-auto text-lg font-semibold tabular-nums text-foreground">{value}</dd>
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
    <dl className="grid grid-cols-2 divide-x rounded-md border bg-card">
      <MetricTile icon={sessionsIcon} label="Today's sessions shown" value={sessionCount} />
      <MetricTile icon={capacityIcon} label="Open places shown" value={remainingCapacity} />
    </dl>
  );
}
