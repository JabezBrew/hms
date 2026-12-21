export function SessionCapacityHint({ form }) {
  if (form.mode !== 'fixed_slot') {
    return (
      <p className="text-sm text-muted-foreground">
        Patients share this booking window. Capacity applies to the whole block.
      </p>
    );
  }

  const date = form.date || form.starts_on;
  const start = Date.parse(`${date}T${form.start_time}`);
  const end = Date.parse(`${date}T${form.end_time}`);
  const minutes = Number(form.slot_minutes);
  const places = Number(form.capacity);
  if (!(end > start) || !Number.isInteger(minutes) || minutes <= 0
    || !Number.isInteger(places) || places <= 0) return null;

  // Availability includes a final shorter slot when the window doesn't divide evenly.
  const count = Math.ceil((end - start) / (minutes * 60_000));
  return (
    <p className="text-sm text-muted-foreground">
      {count} {count === 1 ? 'slot' : 'slots'} × {places} per slot = {count * places} regular places per session
    </p>
  );
}
