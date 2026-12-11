import { expect, it } from 'vitest';
import { reviewReceipt, templateReview } from '../api/templateReview';
import { templateDetail } from '../api/workspace';
import { actorId, ids, requestId, template, time } from './fixtures';

const submitted = {
  id: ids[12], template_id: template.id, base_revision_id: template.current_revision_id,
  title: 'Synthetic proposed title', note_type: template.note_type, body_template: 'Exact synthetic proposal\n',
  is_active: true, change_summary: 'Synthetic summary', status: 'submitted',
  created_by_user_id: ids[13], created_at: time, submitted_by_user_id: ids[13], submitted_at: time,
  resolved_by_user_id: null, resolved_at: null, published_revision_id: null,
};

it('validates one protected open proposal without accepting a terminal or unrelated one', () => {
  const review = { template_id: template.id, current_revision_id: template.current_revision_id, open_proposal: submitted, can_propose: false, can_submit: false, can_publish: true, can_withdraw: true };
  expect(templateReview(review, template.id)).toBe(review);
  expect(() => templateReview({ ...review, open_proposal: { ...submitted, template_id: ids[19] } }, template.id)).toThrow(/could not be confirmed/);
  expect(() => templateReview({ ...review, open_proposal: { ...submitted, status: 'withdrawn', resolved_by_user_id: actorId, resolved_at: time } }, template.id)).toThrow(/could not be confirmed/);
});

it('requires the exact submitted content, publication identity and current actor in a published receipt', () => {
  const command = { actorId, source: template, reviewedProposal: submitted, payload: { client_request_id: requestId, action: 'publish', proposal_id: submitted.id } };
  const currentRevisionId = ids[14];
  const saved = {
    client_request_id: requestId, replayed: false,
    proposal: { ...submitted, status: 'published', resolved_by_user_id: actorId, resolved_at: time, published_revision_id: currentRevisionId },
    published_template: { ...template, title: submitted.title, body_template: submitted.body_template, version: 2, current_revision_id: currentRevisionId, can_manage: false },
  };
  const verify = (value) => reviewReceipt(value, command, templateDetail);
  expect(verify(saved)).toBe(saved);
  expect(() => verify({ ...saved, proposal: { ...saved.proposal, submitted_by_user_id: ids[18] } })).toThrow(/could not be confirmed/);
  expect(() => verify({ ...saved, proposal: { ...saved.proposal, resolved_by_user_id: ids[19] } })).toThrow(/could not be confirmed/);
  expect(() => verify({ ...saved, published_template: { ...saved.published_template, body_template: 'Synthetic altered body' } })).toThrow(/could not be confirmed/);
});
