import { NOTE_TYPES, validDate, validId } from '../model';

const invalid = () => new Error('The template review could not be confirmed.');
const nullableId = (value) => value === null || validId(value);
const statuses = { propose: 'draft', submit: 'submitted', publish: 'published', withdraw: 'withdrawn' };
const contentFields = ['title', 'note_type', 'body_template', 'is_active'];

function proposal(value, id) {
  if (!validId(value?.id) || value.template_id !== id || !validId(value.base_revision_id)
    || !validId(value.created_by_user_id) || !validDate(value.created_at)
    || typeof value.title !== 'string' || !NOTE_TYPES.some(([key]) => key === value.note_type)
    || typeof value.body_template !== 'string' || typeof value.change_summary !== 'string' || typeof value.is_active !== 'boolean'
    || !Object.values(statuses).includes(value.status) || !nullableId(value.published_revision_id)
    || !nullableId(value.submitted_by_user_id) || !nullableId(value.resolved_by_user_id)
    || (value.submitted_by_user_id ? !validDate(value.submitted_at) : value.submitted_at !== null)
    || (value.resolved_by_user_id ? !validDate(value.resolved_at) : value.resolved_at !== null)
    || ((value.status === 'published' || value.status === 'withdrawn') !== Boolean(value.resolved_by_user_id))
    || (value.status !== 'withdrawn' && (value.status !== 'draft') !== Boolean(value.submitted_by_user_id))
    || ((value.status === 'published') !== Boolean(value.published_revision_id))) throw invalid();
  return value;
}

export function templateReview(value, id) {
  if (!value || value.template_id !== id || !validId(value.current_revision_id)
    || ['can_propose', 'can_submit', 'can_publish', 'can_withdraw'].some((key) => typeof value[key] !== 'boolean')) throw invalid();
  const open = value.open_proposal === null ? null : proposal(value.open_proposal, id);
  const matchingSource = open?.base_revision_id === value.current_revision_id;
  if ((open && (!['draft', 'submitted'].includes(open.status) || value.can_propose))
    || (value.can_submit && (!matchingSource || open.status !== 'draft'))
    || (value.can_publish && (!matchingSource || open.status !== 'submitted'))
    || (value.can_withdraw && !open)) throw invalid();
  return value;
}

export function reviewReceipt(value, { actorId, payload, source, reviewedProposal }, validateTemplate) {
  const saved = proposal(value.proposal, source.id);
  if (saved.status !== statuses[payload.action]) throw invalid();
  if (payload.action === 'propose') {
    if (saved.created_by_user_id !== actorId
      || [...contentFields, 'change_summary', 'base_revision_id'].some((key) => saved[key] !== payload[key])) throw invalid();
  } else if (saved.id !== payload.proposal_id
    || [...contentFields, 'change_summary', 'base_revision_id', 'created_by_user_id', 'created_at'].some((key) => saved[key] !== reviewedProposal[key])
    || (payload.action !== 'submit' && ['submitted_by_user_id', 'submitted_at'].some((key) => saved[key] !== reviewedProposal[key]))
    || (payload.action === 'submit' ? saved.submitted_by_user_id : saved.resolved_by_user_id) !== actorId) throw invalid();

  if (payload.action === 'publish') {
    const published = validateTemplate(value.published_template, { id: source.id });
    if (published.current_revision_id !== saved.published_revision_id || published.version !== source.version + 1
      || published.can_manage || published.owner_user_id !== source.owner_user_id
      || (published.visibility ?? 'facility_shared') !== (source.visibility ?? 'facility_shared')
      || contentFields.some((key) => published[key] !== saved[key])) throw invalid();
  } else if (value.published_template !== null) throw invalid();
  return value;
}
