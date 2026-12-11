import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { DefinitionChoice, DefinitionField } from '../DefinitionFields';
import { ExactDefinitionIntent } from '../DefinitionReviewDialog';
import { actorId, current, requestId } from './fixtures';
afterEach(cleanup);
it('starts initial availability without an implicit selected value', () => {
  function Form() { const [value, setValue] = useState(''); return <DefinitionChoice label="Initial availability" value={value} onChange={setValue} options={[["inactive", "Inactive"], ["active", "Active"]]} required />; }
  render(<Form />); expect(screen.getByRole('radio', { name: 'Active' })).not.toBeChecked(); expect(screen.getByRole('radio', { name: 'Inactive' })).not.toBeChecked();
  fireEvent.click(screen.getByRole('radio', { name: 'Inactive' })); expect(screen.getByRole('radio', { name: 'Inactive' })).toBeChecked();
});
it('associates the new field label and description with its editable input', () => {
  render(<DefinitionField label="Permanent code" description="Immutable after creation" value="" onChange={() => {}} required />);
  expect(screen.getByRole('textbox', { name: /Permanent code/ })).toHaveAccessibleDescription('Immutable after creation');
});
it('renders exact i64 version and only requested nullable clear without converting the permanent code', () => {
  const before = current({ version: '9007199254740993', code: ' raw retained identity ' });
  const command = { actorId, before, input: { action: 'correct', subject_id: before.id, input: { client_request_id: requestId, expected_version: before.version, changes: { category: null }, reason: 'Reviewed synthetic correction' } } };
  render(<ExactDefinitionIntent command={command} />);
  expect(screen.getByText('9007199254740993')).toBeVisible();
  expect(screen.getByText('Clear recorded value')).toBeVisible();
  expect(screen.getByText('raw retained identity').textContent).toBe(' raw retained identity ');
});
it('renders an explicit inactive create review and escaped reason text', () => {
  const command = { actorId, before: null, input: { action: 'create', input: { client_request_id: requestId, code: 'SYNTHETIC', name: 'Synthetic test', category: null, specimen_type: 'serum', result_unit: null, is_active: false, reason: '<script>synthetic text</script>' } } };
  const result = render(<ExactDefinitionIntent command={command} />); expect(screen.getByText('Inactive')).toBeVisible(); expect(result.container.querySelector('script')).toBeNull(); expect(screen.getByText('"<script>synthetic text</script>"')).toBeVisible();
});
