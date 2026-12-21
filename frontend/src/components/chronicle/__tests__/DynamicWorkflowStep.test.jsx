import { render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import DynamicWorkflowStep from '../DynamicWorkflowStep';

it('associates repeated observations with their group, field labels and recorded units', () => {
  const stepConfig = {
    title: 'Measurements',
    type: 'structured',
    subsections: ['Before', 'After'].map(name => ({ name, type: 'observation', observationType: 'vitals' })),
  };
  render(<DynamicWorkflowStep stepConfig={stepConfig} formData={{ before: { temperature: 0 } }} onDataChange={vi.fn()} />);
  const reading = name => within(screen.getByRole('group', { name })).getByRole('spinbutton', { name: 'Temperature' });
  expect(reading('Before')).toHaveValue(0);
  expect(reading('After')).toHaveValue(null);
  expect(reading('After')).toHaveAccessibleDescription('°C');
});

it('uses the step title as the text field label and marks listed allergies', () => {
  const stepConfig = { title: 'Assessment', type: 'text', showPatientContext: true };
  render(<DynamicWorkflowStep stepConfig={stepConfig} formData="" onDataChange={vi.fn()}
    patient={{ local_data: { allergies: 'Synthetic substance' } }} />);
  expect(screen.getByRole('textbox', { name: 'Assessment' })).toBeVisible();
  expect(screen.getByText(/Allergies/).querySelector('svg')).toHaveClass('lucide-triangle-alert');
});
