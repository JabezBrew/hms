import { useRef } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { Popover, PopoverContent, PopoverTrigger } from '../popover';
import { WorkflowKeyboardHints, WorkflowSteps, useWorkflowKeyboard } from '../workflow-steps';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Panel({ children, ...options }) {
  const scopeRef = useRef(null);
  useWorkflowKeyboard({ scopeRef, currentStep: 2, totalSteps: 3, ...options });
  return (
    <>
      <button type="button">Chart</button>
      <section ref={scopeRef}>
        <button type="button">Panel</button>
        {children}
      </section>
    </>
  );
}

const navigation = [
  { key: 'PageUp' }, { key: 'PageDown' },
  { ctrlKey: true, key: 'ArrowLeft' }, { ctrlKey: true, key: 'ArrowRight' },
  { metaKey: true, key: 'ArrowLeft' }, { metaKey: true, key: 'ArrowRight' },
  { ctrlKey: true, key: 'Enter' },
];

it('leaves cursor movement, paging and submission keys to editable fields and their descendants', () => {
  const action = vi.fn();
  render(
    <Panel onPrevStep={action} onNextStep={action} onComplete={action}>
      <input aria-label="Text" />
      <input aria-label="Reference" readOnly />
      <textarea aria-label="Note" />
      <select aria-label="Choice"><option>Item</option></select>
      <div contentEditable suppressContentEditableWarning><span>Rich text</span></div>
    </Panel>
  );
  for (const field of ['Text', 'Reference', 'Note', 'Choice'].map(label => screen.getByLabelText(label)).concat(screen.getByText('Rich text'))) {
    for (const keys of navigation) expect(fireEvent.keyDown(field, keys)).toBe(true);
  }
  expect(action).not.toHaveBeenCalled();
});

it('preserves browser tab switching and IME events even on panel controls', () => {
  const action = vi.fn();
  render(<Panel onNextStep={action} onClose={action} />);
  const panel = screen.getByText('Panel');
  for (const key of '123456789') {
    expect(fireEvent.keyDown(panel, { key, metaKey: true })).toBe(true);
    expect(fireEvent.keyDown(panel, { key, ctrlKey: true })).toBe(true);
  }
  expect(fireEvent.keyDown(panel, { key: 'Escape', isComposing: true })).toBe(true);
  expect(fireEvent.keyDown(panel, { key: 'PageDown', isComposing: true })).toBe(true);
  expect(action).not.toHaveBeenCalled();
});

it('only acts inside the active panel and ignores unavailable actions and key repeats', () => {
  const next = vi.fn(), prev = vi.fn(), close = vi.fn(), complete = vi.fn();
  const view = render(<Panel onNextStep={next} onPrevStep={prev} onClose={close} />);
  for (const keys of [...navigation, { key: 'Escape' }]) {
    expect(fireEvent.keyDown(screen.getByText('Chart'), keys)).toBe(true);
  }
  const panel = screen.getByText('Panel');
  for (const keys of navigation) expect(fireEvent.keyDown(panel, keys)).toBe(false);
  expect(next).toHaveBeenCalledTimes(4);
  expect(prev).toHaveBeenCalledTimes(3);
  expect(close).not.toHaveBeenCalled();

  view.rerender(<Panel currentStep={3} onComplete={complete} />);
  expect(fireEvent.keyDown(panel, { key: 'PageUp' })).toBe(true);
  expect(fireEvent.keyDown(panel, { key: 'PageDown' })).toBe(true);
  expect(fireEvent.keyDown(panel, { key: 'Enter', ctrlKey: true, repeat: true })).toBe(true);
  expect(fireEvent.keyDown(panel, { key: 'Enter', ctrlKey: true })).toBe(false);
  view.rerender(<Panel enabled={false} currentStep={3} onComplete={complete} />);
  expect(fireEvent.keyDown(panel, { key: 'Enter', ctrlKey: true })).toBe(true);
  expect(complete).toHaveBeenCalledOnce();
});

it('respects local Escape handling and lets the nested popover close first', async () => {
  const user = userEvent.setup(), close = vi.fn();
  render(
    <Panel onClose={close}>
      <input aria-label="Search" onKeyDown={event => event.preventDefault()} />
      <Popover>
        <PopoverTrigger>Details</PopoverTrigger>
        <PopoverContent><button type="button">Inside</button></PopoverContent>
      </Popover>
    </Panel>
  );
  fireEvent.keyDown(screen.getByLabelText('Search'), { key: 'Escape' });
  await user.click(screen.getByText('Details'));
  expect(await screen.findByText('Inside')).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(screen.queryByText('Inside')).toBeNull();
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByText('Details')).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(close).toHaveBeenCalledOnce();
});

it.each([['MacIntel', '⌘'], ['Win32', 'Ctrl'], ['Linux x86_64', 'Ctrl']])(
  'shows accurate navigation hints on %s and keeps direct steps clickable',
  async (platform, modifier) => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(platform);
    const select = vi.fn(), user = userEvent.setup();
    render(
      <>
        <WorkflowKeyboardHints totalSteps={3} />
        <WorkflowSteps currentStep={2} onStepClick={select} steps={[
          { id: 'draft', title: 'Draft' }, { id: 'edit', title: 'Edit' }, { id: 'review', title: 'Review' },
        ]} />
      </>
    );
    expect(screen.getByText(modifier + ' + ← / →')).toBeInTheDocument();
    const step = screen.getByRole('button', { name: 'Go to step 3: Review' });
    await user.tab();
    await user.tab();
    await user.tab();
    expect(step).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('PgDn');
    await user.keyboard('{Enter}');
    expect(select).toHaveBeenCalledWith(3);
  }
);
