import { useState } from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { PortalVisibility } from '@/contexts/PortalVisibility';
import TreatmentSheetSlideOver from '../TreatmentSheetSlideOver';
import EditNoteSlideOver from '../EditNoteSlideOver';

vi.mock('@/features/clinical-notes/hooks', () => ({ useUpdateNoteEntry: () => ({ isPending: false }) }));
vi.mock('@/features/nursing/components/TreatmentSheetContent', () => ({
  TreatmentSheetContent: () => <input aria-label="Schedule filter" />,
}));

afterEach(cleanup);

function Chart({ edit, visible = true }) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  return (
    <div hidden={!visible}>
      <PortalVisibility.Provider value={visible}>
        <button type="button" onClick={() => setOpen(true)}>Open workspace</button>
        <button type="button" onClick={() => setExpanded(true)}>Show history</button>
        {expanded && <p>Earlier visit</p>}
        {edit
          ? <EditNoteSlideOver open={open} onOpenChange={setOpen} entry={{ data: {} }} />
          : <TreatmentSheetSlideOver open={open} onClose={() => setOpen(false)} />}
      </PortalVisibility.Provider>
    </div>
  );
}

it.each([
  ['Medication Administration Record', false, 'Schedule filter'],
  ['Edit Note', true, 'Reason for Edit (optional)'],
])('keeps the chart interactive beside %s and returns focus after scoped Escape', async (name, edit, label) => {
  const user = userEvent.setup();
  const previousOverflow = document.body.style.overflow;
  render(<Chart edit={edit} />);
  const opener = screen.getByRole('button', { name: 'Open workspace' });
  await user.click(opener);
  const panel = screen.getByRole('dialog', { name });
  expect(panel).toHaveAttribute('data-chronicle-split');
  expect(panel).not.toHaveAttribute('aria-modal', 'true');
  expect(panel).toHaveFocus();
  expect(document.body.style.overflow).toBe(previousOverflow);
  expect(document.querySelector('[data-slot="dialog-overlay"], .fixed.inset-0')).toBeNull();

  const input = within(panel).getByLabelText(label);
  await user.type(input, 'Unsent test');
  await user.click(screen.getByRole('button', { name: 'Show history' }));
  await user.keyboard('{Escape}');
  expect(screen.getByText('Earlier visit')).toBeVisible();
  expect(input).toHaveValue('Unsent test');
  await user.click(input);
  await user.keyboard('{Escape}');
  expect(panel).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
});

it('keeps the inline treatment sheet mounted inside the hidden workspace on reconnect', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<Chart />);
  await user.click(screen.getByRole('button', { name: 'Open workspace' }));
  const filter = screen.getByLabelText('Schedule filter');
  await user.type(filter, 'Testing');
  rerender(<Chart visible={false} />);
  expect(filter).not.toBeVisible();
  rerender(<Chart />);
  expect(screen.getByLabelText('Schedule filter')).toHaveValue('Testing');
  await user.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.getByRole('button', { name: 'Open workspace' })).toHaveFocus();
});
