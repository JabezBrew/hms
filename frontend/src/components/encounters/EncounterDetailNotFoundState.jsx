import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';

import { PageState } from '@/shared/components/page/PageState';
import { Button } from '@/components/ui/button';

export function EncounterDetailNotFoundState({ onBack }) {
  return (
    <PageState
      variant="empty"
      title="Encounter not found"
      description="The requested encounter could not be found."
      icon={FileText}
      action={
        <Button variant="outline" onClick={onBack}>
          <ChevronLeft className="size-4" />
          Back to Encounters
        </Button>
      }
    />
  );
}
