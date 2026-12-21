import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DirectoryFilters as CategoryFilters } from '../categories/components/DirectoryControls';
import { DirectoryFilters as SupplierFilters } from '../suppliers/components/DirectoryControls';
import { DirectoryFilters as CatalogFilters } from '../catalog/components/DirectoryControls';
import { DirectoryFilters as LocationFilters, DirectoryPagination } from '../locations/components/DirectoryControls';
import { SupplierFields } from '../suppliers/components/SupplierFields';
import { InventoryChangeFeedback } from './InventoryChangeFeedback';

afterEach(cleanup);

it.each([
  ['categories', CategoryFilters],
  ['suppliers', SupplierFilters],
  ['catalog', CatalogFilters],
  ['locations', LocationFilters],
])('signals pending %s search changes and clearing until explicit submission', (_, Filters) => {
  const onChange = vi.fn();
  const view = search => <Filters state={{ search }} onChange={onChange} />;
  const { rerender } = render(view(''));
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'test' } });
  expect(screen.getByRole('status')).toHaveTextContent('Search changes pending');
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.submit(input.form);
  expect(onChange).toHaveBeenCalledWith({ search: 'test' });
  rerender(view('test'));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  fireEvent.change(input, { target: { value: '' } });
  expect(screen.getByRole('status')).toHaveTextContent('clear the previous search');
  fireEvent.submit(input.form);
  rerender(view(''));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

it('reveals a new review or error but keeps focus on the consent control when acknowledged', () => {
  const review = {};
  const props = { review, label: 'Reviewed', setConsent: vi.fn(), consent: false };
  const { rerender } = render(<InventoryChangeFeedback {...props} />);
  const cue = screen.getByText(/Check the details/);
  expect(cue).toHaveFocus();
  expect(cue.scrollIntoView).toHaveBeenCalledWith({ block: 'start', inline: 'nearest' });
  const checkbox = screen.getByRole('checkbox');
  checkbox.focus();
  rerender(<InventoryChangeFeedback {...props} consent />);
  expect(checkbox).toHaveFocus();
  rerender(<InventoryChangeFeedback error="Select a parent" />);
  expect(screen.getByRole('alert')).toHaveFocus();
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
});

it('requires blank supplier creation and correction inputs without imposing new restrictions on unchanged historical names', () => {
  const fields = { code: '', name: '', reason: '' };
  const { rerender } = render(<SupplierFields create fields={fields} />);
  expect(screen.getByLabelText('Permanent supplier code')).toBeInvalid();
  expect(screen.getByLabelText('Supplier name')).toBeInvalid();
  rerender(<SupplierFields fields={fields} selection={{ supplier: { name: '', code: 'HIST', version: 1 } }} />);
  expect(screen.getByLabelText('Supplier name')).toBeValid();
  expect(screen.getByLabelText('Correction reason')).toBeInvalid();
});

it('flags an incomplete replacement email and retains the existing server syntax policy', () => {
  const supplier = { name: 'Supplier', code: 'HIST', version: 1, email: 'old-value' };
  const view = email => <SupplierFields selection={{ supplier }}
    fields={{ name: supplier.name, emailMode: 'text', email, reason: 'Review' }} />;
  const { rerender } = render(view('old-value'));
  const email = screen.getByLabelText('Email');
  expect(email).toBeValid();
  rerender(view('abc'));
  expect(email).toBeInvalid();
  rerender(view('"a b@c"@bücher.example'));
  expect(email).toBeValid();
  rerender(view(''));
  expect(email).toBeValid();
});

it('hides unavailable pagination on one-page directories while preserving backwards navigation', () => {
  const { rerender } = render(<DirectoryPagination page={0} hasNext={false} />);
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  rerender(<DirectoryPagination page={1} hasNext={false} />);
  expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
});
