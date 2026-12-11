// Presentation-unit controls; no real browser or authorization claim.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { VerificationActionButton, VerificationReviewActions } from '../VerificationReviewActions';

afterEach(cleanup);
const workflow = (purpose, rule) => ({ phase: 'review', detail: { purpose, rule }, canConfirm: rule === 'eligible', busy: false, locked: false });

it('prevents selecting an own-entry whole order and preserves an eligible individual result', () => {
  const whole = vi.fn(), individual = vi.fn();
  render(<><VerificationActionButton purpose="order" rule="own_entry" current canReview onReview={whole} />
    <VerificationActionButton purpose="result" rule="eligible" current canReview onReview={individual} /></>);
  fireEvent.click(screen.getByRole('button', { name: 'Verify All' }));
  fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
  expect(whole).not.toHaveBeenCalled(); expect(individual).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Another authorized reviewer must verify the whole order/)).toBeInTheDocument();
});

it('conceals stale rule explanations and prevents selection without current admission', () => {
  const select = vi.fn();
  render(<VerificationActionButton purpose="result" rule="own_entry" current={false} canReview onReview={select} />);
  expect(screen.queryByText(/You entered this result/)).not.toBeInTheDocument();
  expect(screen.getByText(/Refresh the records/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Verify' })); expect(select).not.toHaveBeenCalled();
});

it('does not turn an eligible rule into missing verification access', () => {
  const select = vi.fn();
  render(<VerificationActionButton purpose="result" rule="eligible" current canReview={false} onReview={select} />);
  expect(screen.getByRole('button', { name: 'Verify' })).toBeDisabled();
  expect(screen.getByText(/access is unavailable in this session/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Verify' })); expect(select).not.toHaveBeenCalled();
});

it('explains whole-order own-entry refusal while preserving another individual action', () => {
  const blocked = vi.fn(), allowed = vi.fn();
  render(<><VerificationReviewActions workflow={workflow('order', 'own_entry')} onConfirm={blocked} />
    <VerificationReviewActions workflow={workflow('result', 'eligible')} onConfirm={allowed} /></>);
  expect(screen.getByText(/pending result in this order/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Verify All' }));
  fireEvent.click(screen.getByRole('button', { name: 'Verify Result' }));
  expect(blocked).not.toHaveBeenCalled(); expect(allowed).toHaveBeenCalledTimes(1);
});

it('keeps the whole-order promise explicit when its current rule is eligible', () => {
  render(<VerificationReviewActions workflow={workflow('order', 'eligible')} />);
  expect(screen.getByText(/including results outside this page/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Verify All' })).toBeEnabled();
});

it('keeps no-pending distinct from order completion', () => {
  render(<VerificationReviewActions workflow={workflow('order', 'no_pending_results')} />);
  expect(screen.getByText(/does not mean every ordered test has a result/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Verify All' })).toBeDisabled();
});

it('allows dismissal for manual saved-record review while locking a new unknown command', () => {
  const dismiss = vi.fn();
  render(<VerificationReviewActions workflow={{ ...workflow('order', 'eligible'), phase: 'unknown', locked: true, dismissalLocked: false, canConfirm: false }} onCancel={dismiss} />);
  expect(screen.getByRole('alert')).toHaveTextContent(/Refreshing eligibility cannot confirm this request/);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); expect(dismiss).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Refresh verification review' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Verify All' })).toBeDisabled();
});
