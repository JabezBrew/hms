import { expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChronicleClinicalPermissionsContext } from '@/features/patients/chronicle/clinicalPermissions';
import { captured, result, stamp } from '@/features/laboratory/ordered-definition/__tests__/fixtures';
import TimelineEntry from '../TimelineEntry';

vi.mock('@/lib/api/v2/runtime', async importOriginal => ({ ...await importOriginal(), isRustV2ApiMode: () => true }));

function chart(full) {
  const entry = { id: 'lab', type: 'lab_result', timestamp: stamp, data: result() };
  return (
    <ChronicleClinicalPermissionsContext.Provider value={{ can_view_full_clinical: full }}>
      <div className="chronicle-record"><TimelineEntry entry={entry} /></div>
    </ChronicleClinicalPermissionsContext.Provider>
  );
}

it('keeps the captured definition exclusively in result details', async () => {
  const user = userEvent.setup();
  render(chart(true));
  expect(screen.getByText('12')).toBeVisible();
  expect(screen.queryByText('Definition recorded with order')).toBeNull();
  expect(screen.queryByText(captured().code)).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Result details' }));
  const panel = within(await screen.findByRole('dialog'));
  await user.click(panel.getByText('Definition recorded with order'));
  expect(panel.getByText(captured().code)).toBeVisible();
});

it('keeps the reading visible without exposing full details in summary mode', () => {
  render(chart(false));
  expect(screen.getByText('12')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Result details' })).toBeNull();
  expect(screen.queryByText(captured().code)).toBeNull();
});
