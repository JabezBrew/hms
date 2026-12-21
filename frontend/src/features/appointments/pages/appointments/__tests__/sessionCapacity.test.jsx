import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SessionCapacityHint } from '../../../components/SessionCapacityHint';
import { slotAvailability, summarizeSlotCapacity } from '../../../components/doctor-availability-calendar/availabilityUtils';
import { SessionRows } from '../AppointmentScheduleSections';
import { sessionOverview } from '../appointmentsPageUtils';

const session = {
  id: 'block', name: 'Morning', clinic_id: 'clinic', mode: 'capacity_block',
  is_active: true, starts_at: '2026-12-17T08:00Z', ends_at: '2026-12-17T12:00Z',
  capacity: 20, booked_count: 1, remaining_capacity: 19,
};
const fixed = {
  ...session, id: 'fixed', name: 'Timed', mode: 'fixed_slot', slot_minutes: 30,
  booked_count: 0, remaining_capacity: 160,
};

describe('Session capacity', () => {
  it('labels capacity per slot and shows the server count across all slots', () => {
    const { rows, remainingCapacity } = sessionOverview([fixed], []);
    expect(remainingCapacity).toBe(160);
    render(<SessionRows sessions={rows} />);
    expect(screen.getByText('per slot')).toHaveTextContent('20');
    expect(screen.getByText('left in session')).toHaveTextContent('160');
  });

  it('shows the effect of per-slot capacity before creating a session or template', () => {
    const form = { mode: 'fixed_slot', start_time: '08:00', end_time: '12:00', capacity: '20', slot_minutes: 30 };
    const { rerender } = render(<SessionCapacityHint form={{ ...form, date: '2026-12-17' }} />);
    expect(screen.getByText(/8 slots × 20 per slot = 160/)).toBeVisible();
    rerender(<SessionCapacityHint form={{ ...form, starts_on: '2026-12-17', slot_minutes: 50 }} />);
    expect(screen.getByText(/5 slots × 20 per slot = 100/)).toBeVisible();
    rerender(<SessionCapacityHint form={{ ...form, mode: 'capacity_block' }} />);
    expect(screen.getByText(/whole block/)).toBeVisible();
  });

  it('excludes blocked time even if an older session response still includes the places', () => {
    const blocked = { ...session, id: 'generated', booked_count: 0, remaining_capacity: 20 };
    const overview = sessionOverview([session, blocked], [
      { session_id: blocked.id, starts_at: session.starts_at, ends_at: session.ends_at },
    ]);
    expect(overview.remainingCapacity).toBe(19);
    expect(overview.overlaps.size).toBe(0);
    render(<SessionRows sessions={overview.rows} />);
    expect(screen.getByText('blocked')).toBeVisible();
    expect(screen.getByText('open')).toBeVisible();
  });

  it('preserves partially blocked fixed-slot counts and respects practitioner and time boundaries', () => {
    const sessions = [
      { ...session, practitioner_user_id: 'staff' },
      { ...fixed, practitioner_user_id: 'staff', remaining_capacity: 140 },
      { ...session, id: 'other', practitioner_user_id: 'other-staff' },
    ];
    const overview = sessionOverview(sessions, [
      { practitioner_user_id: 'staff', starts_at: session.starts_at, ends_at: '2026-12-17T08:30Z' },
      { session_id: 'other', starts_at: session.ends_at, ends_at: '2026-12-17T12:30Z' },
    ]);
    expect(overview.remainingCapacity).toBe(159);
    expect(overview.rows[0].blocked).toBe(true);
    expect(overview.rows[1].remaining_capacity).toBe(140);
  });

  it('flags overlapping clinic sessions without prohibiting concurrent or adjacent schedules', () => {
    const overview = sessionOverview([
      session, fixed, { ...session, id: 'other', clinic_id: 'other' },
      { ...session, id: 'next', starts_at: session.ends_at, ends_at: '2026-12-17T13:00Z' },
    ], []);
    expect(overview.overlaps).toEqual(new Set(['fixed', 'block']));
    expect(overview.rows).toHaveLength(4);
  });
});

describe('Booking summary', () => {
  it('never counts blocked or cancelled places as remaining, overbookable or booked', () => {
    const available = { status: 'free', capacity: { max: 20, booked: 1, remaining: 19, overbook_remaining: 21 } };
    const closed = { status: 'busy-unavailable', capacity: { max: 20, booked: 0, remaining: 20, overbook_remaining: 21 } };
    expect(slotAvailability(closed)).toMatchObject({ blocked: true, selectable: false, remaining: 0, overbook: false });
    expect(summarizeSlotCapacity([available, closed, { ...closed, status: 'cancelled' }])).toMatchObject({
      totalRemaining: 19, totalBooked: 1, totalOverbookRemaining: 2,
    });
  });

  it('includes real bookings on a subsequently blocked slot and actual overbooked counts', () => {
    const totals = summarizeSlotCapacity([
      { status: 'busy-unavailable', capacity: { max: 20, booked: 3, remaining: 0 } },
      { status: 'overbook_available', capacity: { max: 20, booked: 21, remaining: 0, overbook_remaining: 1 } },
    ]);
    expect(totals).toMatchObject({ totalRemaining: 0, totalBooked: 24, totalOverbookRemaining: 1 });
  });
});
