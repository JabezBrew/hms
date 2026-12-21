import { PageState } from '@/shared/components/page/PageState';

export function EncounterListErrorState({ error, onRetry }) {
  return (
    <PageState
      variant="error"
      title="Unable to load encounters"
      description={error?.message || 'Please try again.'}
      action={onRetry}
    />
  );
}
