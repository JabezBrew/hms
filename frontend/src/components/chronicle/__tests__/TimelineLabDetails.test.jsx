import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ChronicleClinicalPermissionsContext } from '@/features/patients/chronicle/clinicalPermissions';
import { captured, result, stamp } from '@/features/laboratory/ordered-definition/__tests__/fixtures';
import TimelineEntry from '../TimelineEntry';

vi.mock('@/lib/api/v2/runtime', async importOriginal => ({ ...await importOriginal(), isRustV2ApiMode: () => true }));

function chart(full) {
  const entry = { id: 'lab', type: 'lab_result', timestamp: stamp, data: { ...result(), clinical_notes: 'Private narrative' } };
  return (
    <ChronicleClinicalPermissionsContext.Provider value={{ can_view_full_clinical: full }}>
      <div className="chronicle-record"><TimelineEntry entry={entry} /></div>
    </ChronicleClinicalPermissionsContext.Provider>
  );
}

it.each([true, false])('shows the reading without a result dialog for full access %s', full => {
  render(chart(full));
  expect(screen.getByText('12')).toBeVisible();
  expect(screen.queryByText('Definition recorded with order')).toBeNull();
  expect(screen.queryByText(captured().code)).toBeNull();
  expect(screen.queryByText('Private narrative')).toBeNull();
  expect(screen.queryByRole('button', { name: /^(View|Result) details$/ })).toBeNull();
});
