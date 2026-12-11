import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { AvailabilityCalendarPanel } from './AvailabilityCalendarPanel';

it('lets keyboard users find month navigation without submitting the booking form', async () => {
  const user = userEvent.setup();
  const next = vi.fn();
  const previous = vi.fn();
  const submit = vi.fn((event) => event.preventDefault());

  render(
    <form onSubmit={submit}>
      <AvailabilityCalendarPanel
        currentMonth={new Date(2026, 11, 1)}
        goToNextMonth={next}
        goToPreviousMonth={previous}
        isLoading
      />
    </form>,
  );

  await user.tab();
  expect(screen.getByRole('button', { name: 'Previous month' })).toHaveFocus();
  await user.keyboard('{Enter}');
  await user.tab();
  expect(screen.getByRole('button', { name: 'Next month' })).toHaveFocus();
  await user.keyboard('{Enter}');

  expect(previous).toHaveBeenCalledOnce();
  expect(next).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
});
