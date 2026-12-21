import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.js';
import XCircle from 'lucide-react/dist/esm/icons/circle-x.js';

import { PageState } from '@/shared/components/page/PageState';
import { Button } from '@/components/ui/button';

export function EncounterDetailErrorState({ message, onBack }) {
  return (
    <PageState
      variant="error"
      title="Unable to load encounter"
      description={message || 'Please try again.'}
      icon={XCircle}
      action={
        <Button variant="outline" onClick={onBack}>
          <ChevronLeft className="size-4" />
          Back to Encounters
        </Button>
      }
    />
  );
}
