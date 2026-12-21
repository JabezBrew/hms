import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import ClinicalNotePreview from '../ClinicalNotePreview';

it('labels only the first two nonempty clinical fields and retains a clipped value', () => {
  const preview = '{"_meta":"hidden","history":"","chief_complaint":"First \\"quoted\\" field","objective":"Second field…';
  const { container } = render(<ClinicalNotePreview preview={preview} />);
  expect(screen.getByText('Chief complaint')).toBeVisible();
  expect(screen.getByText('First "quoted" field')).toBeVisible();
  expect(screen.getByText('Objective')).toBeVisible();
  expect(screen.getByText('Second field…')).toBeVisible();
  expect(container).not.toHaveTextContent(/hidden|_meta|[{}]/);
});

it('keeps complete fields when the next key or escape is cut off', () => {
  const { rerender } = render(<ClinicalNotePreview preview={'{"plan":"First","examin…'} />);
  expect(screen.getByText('First')).toBeVisible();
  rerender(<ClinicalNotePreview preview={'{"plan":"First","objective":"Second\\u00…'} />);
  expect(screen.getByText('First')).toBeVisible();
  expect(screen.queryByText(/Second/)).toBeNull();
});

it('labels line-based SOAP notes and limits the collapsed list to two rows', () => {
  render(<ClinicalNotePreview preview={'S: First\nObjective:\nSecond\nA: Third\nP: Fourth…'} />);
  expect(screen.getByText('Subjective')).toBeVisible();
  expect(screen.getByText('First')).toBeVisible();
  expect(screen.getByText('Objective')).toBeVisible();
  expect(screen.getByText('Second')).toBeVisible();
  expect(screen.queryByText(/Third|Fourth/)).toBeNull();
});

it('renders narrative excerpts as text without reformatting numbers or interpreting markup', () => {
  const preview = '09:00 1.00 <b>example</b>…';
  const { container } = render(<ClinicalNotePreview preview={preview} />);
  expect(screen.getByText(preview)).toBeVisible();
  expect(container.querySelector('b')).toBeNull();
});

it.each([undefined, '  ', { body: 'hidden' }, '[{"history":"hidden"}]', '{"unknown":"hidden…',
  '{"_meta":{"subjective":"hidden…', '{"history":"\\u0…', '{"history":"…',
])('does not fall back to raw fields for missing or unsupported excerpts %#', preview => {
  const { container } = render(<ClinicalNotePreview preview={preview} />);
  expect(container).toBeEmptyDOMElement();
});
