import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { AvailabilityCalendarPanel } from './AvailabilityCalendarPanel';
import { buildAvailabilityState } from './availabilityUtils';

it('lets keyboard users find month navigation without submitting the booking form', async () => {
  const user = userEvent.setup();
  const next = vi.fn();
  const change = vi.fn();
  const previous = vi.fn();
  const submit = vi.fn((event) => event.preventDefault());

  render(
    <form onSubmit={submit}>
      <AvailabilityCalendarPanel
        currentMonth={new Date(2026, 11, 1)}
        setCurrentMonth={change}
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
  expect(screen.getByRole('combobox', { name: 'Month' })).toHaveFocus();
  await user.tab();
  const year = screen.getByRole('combobox', { name: 'Year' });
  expect(year).toHaveFocus();
  await user.selectOptions(year, '2027');
  expect(change).toHaveBeenCalledWith(new Date(2027, 11, 1));
  await user.tab();
  expect(screen.getByRole('button', { name: 'Next month' })).toHaveFocus();
  await user.keyboard('{Enter}');

  expect(previous).toHaveBeenCalledOnce();
  expect(next).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
});

it('shows a single labeled calendar and disables dates without slots', async () => {
  const handleSelect = vi.fn();
  const user = userEvent.setup();
  render(
    <AvailabilityCalendarPanel
      availableDates={[new Date(2026, 11, 14)]}
      unavailableDates={[new Date(2026, 11, 15)]}
      currentMonth={new Date(2026, 11, 1)}
      handleSelect={handleSelect}
    />,
  );
  const calendar = await screen.findByRole('grid', { name: 'December 2026' });
  expect(calendar).toBeVisible();
  expect(screen.getAllByRole('combobox')).toHaveLength(2);
  expect(screen.getByText('15')).toBeDisabled();
  expect(screen.getByText('16')).toBeDisabled();
  await user.click(screen.getByText('14'));
  expect(handleSelect.mock.calls[0][0]).toEqual(new Date(2026, 11, 14));
});

it('distinguishes full or blocked days from dates without any sessions', () => {
  const first = new Date(2032, 0, 3);
  const second = new Date(2032, 0, 4);
  const state = buildAvailabilityState({
    calendarStart: first,
    calendarEnd: new Date(2032, 0, 5),
    blockedTimes: [],
    slotsData: [
      { start: first.toISOString(), status: 'busy-unavailable' },
      { start: second.toISOString(), capacity: { max: 1, remaining: 0 } },
    ],
  });
  expect(state.unavailableDates).toEqual([first, second]);
  expect(state.availableDates).toEqual([]);
});
