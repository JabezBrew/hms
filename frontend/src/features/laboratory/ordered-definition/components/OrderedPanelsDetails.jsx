function PanelList({ panels }) {
  if (panels.length === 0) return <p className="text-sm">None selected</p>;

  return (
    <ul className="space-y-2">
      {panels.map(panel => {
        let count = 0;
        for (const bit of panel.member_bits) if (bit === '1') count += 1;
        return (
          <li key={panel.id} className="min-w-0 rounded-md bg-background px-3 py-2 [overflow-wrap:anywhere]">
            <p className="text-sm font-medium">{panel.name || panel.code || 'Unnamed panel'}</p>
            <p className="text-xs text-muted-foreground">
              {panel.name && panel.code && <span className="mr-2 font-mono">{panel.code}</span>}
              {count === 1 ? '1 test' : `${count} tests`}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

export function OrderedPanelsDetails({ selection }) {
  if (!selection) return null;

  return (
    <section className="rounded-lg border border-border bg-card/50 p-4">
      <h3 className="mb-3 font-heading text-sm font-medium text-muted-foreground">Panels ordered</h3>
      {selection.state === 'legacy_unknown'
        ? <p className="text-sm">Historical panel selection unknown</p>
        : <PanelList panels={selection.panels} />}
    </section>
  );
}
