import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import NoteDetailModal from '../NoteDetailModal';
import { safeStorage } from '@/lib/safe-storage';
import { PortalVisibility } from '@/contexts/PortalVisibility';

afterEach(() => {
  safeStorage.remove('chronicle_detail_geometry');
  safeStorage.remove('chronicle_reader_geometry');
});

function pointerDispatcher(handle) {
  // This test DOM does not supply a PointerEvent constructor.
  return (type, x, y, pointerId = 7) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    fireEvent(handle, Object.assign(event, { pointerId, isPrimary: true }));
  };
}

function Example({ title }) {
  const [open, setOpen] = useState(false);
  return <>
    <button onClick={() => setOpen(true)}>{title}</button>
    <NoteDetailModal entry={{ title, type: 'chart', content: 'Synthetic chart detail' }}
      open={open} onOpenChange={setOpen} />
  </>;
}

it('keeps independent non-blocking details inside the chart and respects the adjacent editor', async () => {
  const user = userEvent.setup();
  const view = render(<div className="chronicle-record">
    <Example title="First chart" />
    <Example title="Second chart" />
    <textarea aria-label="Draft" />
  </div>);
  await user.click(screen.getByRole('button', { name: 'First chart' }));
  const first = screen.getByRole('dialog', { name: 'First chart' });
  expect(first.parentElement).toHaveClass('chronicle-record');
  expect(first).not.toHaveAttribute('aria-modal', 'true');
  await user.type(screen.getByLabelText('Draft'), 'Review');
  await user.keyboard('{Escape}');
  expect(first).toBeVisible();
  const second = screen.getByRole('button', { name: 'Second chart' });
  await user.click(second);
  expect(first).toBeVisible();
  const panel = screen.getByRole('dialog', { name: 'Second chart' });
  within(panel).getByRole('button', { name: 'Close' }).focus();
  await user.keyboard('{Escape}');
  expect(second).toHaveFocus();
  expect(screen.getByRole('dialog')).toBe(first);
  expect(screen.getByLabelText('Draft')).toHaveValue('Review');
  view.rerender(<PortalVisibility.Provider value={false}><NoteDetailModal
    open entry={{ type: 'chart', title: 'Retained' }} /></PortalVisibility.Provider>);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('captures only the active pointer, leaves the draft focused and stops moving on cancel', async () => {
  const user = userEvent.setup();
  render(<div className="chronicle-record">
    <Example title="Chart" />
    <textarea aria-label="Draft" />
  </div>);
  await user.click(screen.getByRole('button', { name: 'Chart' }));
  const panel = screen.getByRole('dialog');
  const handle = within(panel).getByRole('button', { name: 'Move window' });
  const draft = screen.getByLabelText('Draft');
  await user.type(draft, 'Review');
  let captured;
  handle.setPointerCapture = id => { captured = id; };
  const dispatch = pointerDispatcher(handle);
  dispatch('pointerdown', 10, 10);
  expect(captured).toBe(7);
  dispatch('pointermove', 12, 10);
  dispatch('pointermove', 40, 10, 8);
  expect(panel.style.getPropertyValue('--reader-x')).toBe('');
  dispatch('pointermove', 70, 90);
  dispatch('pointercancel', 70, 90);
  dispatch('pointermove', 100, 90);
  expect(panel.style.getPropertyValue('--reader-x')).toBe('60px');
  expect(panel.style.getPropertyValue('--reader-y')).toBe('80px');
  expect(draft).toHaveFocus();
  await user.keyboard(' continued');
  expect(draft).toHaveValue('Review continued');
});

it('resizes entry detail from the opposite corner and keeps the adjacent draft active', async ({ onTestFinished }) => {
  const viewport = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1024);
  onTestFinished(() => viewport.mockRestore());
  const user = userEvent.setup();
  render(<div className="chronicle-record">
    <Example title="Observation" />
    <textarea aria-label="Draft" />
  </div>);
  await user.click(screen.getByRole('button', { name: 'Observation' }));
  const panel = screen.getByRole('dialog');
  const handle = panel.querySelector('[data-resize="nw"]');
  const draft = screen.getByLabelText('Draft');
  await user.type(draft, 'Pending');
  panel.getBoundingClientRect = () => ({ left: 60, top: 120, width: 500, height: 400 });
  handle.setPointerCapture = () => {};
  const send = pointerDispatcher(handle);
  send('pointerdown', 60, 120);
  send('pointermove', 100, 150);
  expect(panel.style.getPropertyValue('--reader-x')).toBe('100px');
  expect(panel.style.getPropertyValue('--reader-y')).toBe('150px');
  expect(panel.style.getPropertyValue('--window-width')).toBe('460px');
  expect(panel.style.getPropertyValue('--window-height')).toBe('370px');
  send('pointermove', 950, 750);
  expect(safeStorage.getJSON('chronicle_detail_geometry')).toBeNull();
  send('pointerup', 950, 750);
  expect(safeStorage.getJSON('chronicle_detail_geometry')).toEqual({
    x: 288, y: 328, width: 272, height: 192, chartEnd: 0,
  });
  send('pointermove', 10, 10);
  expect(panel.style.getPropertyValue('--window-width')).toBe('272px');
  expect(panel.style.getPropertyValue('--window-height')).toBe('192px');
  expect(panel.style.getPropertyValue('--reader-x')).toBe('288px');
  expect(panel.style.getPropertyValue('--reader-y')).toBe('328px');
  expect(draft).toHaveFocus();
  expect(draft).toHaveValue('Pending');
  await user.click(within(panel).getByRole('button', { name: 'Close' }));
  await user.click(screen.getByRole('button', { name: 'Observation' }));
  const reopened = screen.getByRole('dialog');
  expect(reopened.style.getPropertyValue('--window-width')).toBe('272px');
  expect(reopened.style.getPropertyValue('--reader-y')).toBe('328px');
  fireEvent.click(within(reopened).getByRole('button', { name: 'Resize window' }));
  expect(reopened).not.toHaveAttribute('data-resized');
  expect(reopened.style.getPropertyValue('--window-width')).toBe('');
  expect(reopened.style.getPropertyValue('--reader-x')).toBe('288px');
});

it('ignores malformed saved values and keeps details independent of notes', async () => {
  const user = userEvent.setup();
  safeStorage.setJSON('chronicle_reader_geometry', { x: 55, y: 66, width: 510, height: 400 });
  safeStorage.setJSON('chronicle_detail_geometry', { x: -8, y: '20px', width: 10, height: 1e20 });
  render(<Example title="Chart" />);
  await user.click(screen.getByRole('button', { name: 'Chart' }));
  const panel = screen.getByRole('dialog');
  expect(panel.style.getPropertyValue('--reader-x')).toBe('');
  expect(panel).not.toHaveAttribute('data-resized');
  expect(panel.style.getPropertyValue('--window-width')).toBe('');
  screen.getByRole('button', { name: 'Move window' }).focus();
  await user.keyboard('{ArrowRight}');
  expect(safeStorage.getJSON('chronicle_reader_geometry').width).toBe(510);
});

it('retains a position for this tab when browser storage refuses the write', async () => {
  const user = userEvent.setup();
  render(<Example title="Chart" />);
  const open = () => user.click(screen.getByRole('button', { name: 'Chart' }));
  await open();
  const write = vi.spyOn(safeStorage, 'setJSON').mockReturnValueOnce(false);
  try {
    screen.getByRole('button', { name: 'Move window' }).focus();
    await user.keyboard('{ArrowRight}{Escape}');
    expect(write).toHaveBeenCalledTimes(1);
    await open();
    const panel = screen.getByRole('dialog');
    expect(panel.style.getPropertyValue('--reader-x')).toBe('12px');
    screen.getByRole('button', { name: 'Move window' }).focus();
    await user.keyboard('{Enter}');
    expect(panel.style.getPropertyValue('--reader-x')).toBe('');
  } finally {
    write.mockRestore();
  }
});
