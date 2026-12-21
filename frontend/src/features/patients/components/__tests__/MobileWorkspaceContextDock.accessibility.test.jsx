import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import MobileWorkspaceContextDock from '../MobileWorkspaceContextDock';

const context = Object.freeze({
  patientName: 'Synthetic context patient',
  visitLabel: 'Selected earlier visit',
  entryCount: 1,
  encounter: {
    title: 'Selected earlier encounter',
    status: 'completed',
    dateRange: 'Synthetic selected visit period',
  },
  recentNotes: [],
  latestVitals: [],
  medications: [],
  labs: [],
});

let desktopMedia;
let mediaListeners;

beforeEach(() => {
  mediaListeners = new Set();
  desktopMedia = {
    matches: false,
    media: '(min-width: 64rem)',
    addEventListener: vi.fn((event, listener) => {
      if (event === 'change') mediaListeners.add(listener);
    }),
    removeEventListener: vi.fn((event, listener) => {
      if (event === 'change') mediaListeners.delete(listener);
    }),
  };
  vi.spyOn(window, 'matchMedia').mockReturnValue(desktopMedia);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function View({ currentContext = context, activeWorkspace = 'labs' }) {
  return <>
    <button type="button">Background clinical action</button>
    <MobileWorkspaceContextDock activeWorkspace={activeWorkspace} context={currentContext} />
  </>;
}

async function openContext() {
  const events = userEvent.setup();
  const trigger = screen.getByRole('button', { name: 'Context' });
  await events.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: 'Order labs' });
  const close = within(dialog).getByRole('button', { name: 'Close clinical context' });
  await waitFor(() => expect(close).toHaveFocus());
  return { events, trigger, dialog, close };
}

describe('mobile clinical context modal accessibility', () => {
  it('returns focus to an inline panel action after reviewing context', async () => {
    render(<MobileWorkspaceContextDock activeWorkspace="insurance" context={context} triggerPlacement="inline" />);
    const events = userEvent.setup();
    const trigger = screen.getByRole('button', { name: 'Context' });
    expect(trigger.parentElement).not.toHaveClass('fixed');
    await events.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Insurance' });
    await events.click(within(dialog).getByRole('button', { name: 'Close clinical context' }));
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('focuses the sole close control and isolates the unchanged selected-visit content from the background', async () => {
    render(<View />);
    const background = screen.getByRole('button', { name: 'Background clinical action' });
    const { events, trigger, dialog } = await openContext();

    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(trigger).toHaveAttribute('aria-controls', dialog.id);
    expect(within(dialog).getAllByRole('button')).toHaveLength(1);
    expect(within(dialog).getByText('Synthetic context patient')).toBeInTheDocument();
    expect(within(dialog).getByText('Selected earlier visit · 1 entry')).toBeInTheDocument();
    expect(within(dialog).getByText('Selected earlier encounter')).toBeInTheDocument();
    expect(within(dialog).getByText('completed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Background clinical action' })).not.toBeInTheDocument();
    expect(background.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(document.body.style.pointerEvents).toBe('none');

    await events.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.getByRole('button', { name: 'Background clinical action' })).toBe(background);
    expect(background.closest('[aria-hidden="true"]')).toBeNull();
    expect(document.body.style.pointerEvents).not.toBe('none');
  });

  it('contains Tab, Shift+Tab and attempted background focus inside the actual modal', async () => {
    render(<View />);
    const background = screen.getByRole('button', { name: 'Background clinical action' });
    const { events, close } = await openContext();

    await events.tab();
    expect(close).toHaveFocus();
    await events.tab({ shift: true });
    expect(close).toHaveFocus();
    act(() => background.focus());
    expect(close).toHaveFocus();

    await events.click(close);
  });

  it.each(['Escape', 'close control', 'backdrop'])('closes with %s, returns focus to the actual trigger and opens once on the next activation', async method => {
    render(<View />);
    const { events, trigger, dialog, close } = await openContext();

    if (method === 'Escape') await events.keyboard('{Escape}');
    else if (method === 'close control') await events.click(close);
    else {
      const backdrop = dialog.parentElement.querySelector('[data-slot="mobile-context-overlay"]');
      expect(backdrop).not.toBeNull();
      await events.click(backdrop);
    }

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await events.click(trigger);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close clinical context' })).toHaveLength(1);
    await events.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('keeps Escape local to the context instead of closing its containing workspace', async () => {
    const workspaceEscape = vi.fn();
    const handleWorkspaceKey = event => {
      if (event.key === 'Escape') workspaceEscape();
    };
    window.addEventListener('keydown', handleWorkspaceKey);
    try {
      render(<View />);
      const { events, trigger } = await openContext();
      await events.keyboard('{Escape}');
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(workspaceEscape).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', handleWorkspaceKey);
    }
  });

  it('releases modal isolation when the mobile sheet becomes CSS-hidden at the desktop breakpoint', async () => {
    render(<View />);
    const background = screen.getByRole('button', { name: 'Background clinical action' });
    await openContext();

    act(() => {
      desktopMedia.matches = true;
      mediaListeners.forEach(listener => listener({ matches: true, media: desktopMedia.media }));
    });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(background.closest('[aria-hidden="true"]')).toBeNull();
    expect(document.body.style.pointerEvents).not.toBe('none');
    act(() => background.focus());
    expect(background).toHaveFocus();
  });

  it.each([
    { currentContext: null },
    { activeWorkspace: null },
  ])('removes the clinical dialog and releases its background when its parent hides context: %j', async removed => {
    const view = render(<View />);
    const background = screen.getByRole('button', { name: 'Background clinical action' });
    await openContext();
    view.rerender(<View {...removed} />);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByText('Synthetic context patient')).not.toBeInTheDocument();
    expect(background.closest('[aria-hidden="true"]')).toBeNull();
    expect(document.body.style.pointerEvents).not.toBe('none');
    act(() => background.focus());
    expect(background).toHaveFocus();
  });
});
