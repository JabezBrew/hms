export function InventorySearchFeedback({ draft, applied = '', error }) {
  if (error) {
    return <p role="alert" className="col-span-full w-full text-sm text-destructive">{error}</p>;
  }
  const query = draft.trim();
  if (query === applied) return null;
  return (
    <p role="status" className="col-span-full w-full text-sm text-muted-foreground">
      {query
        ? 'Search changes pending. Press Enter or select Search to update the results.'
        : 'Press Enter or select Search to clear the previous search.'}
    </p>
  );
}
