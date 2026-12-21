import { EncounterForm } from '@/components/encounters/EncounterForm';
import { useParams } from 'react-router-dom';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { usePageMeta } from '@/shared/hooks/usePageMeta';

export default function EncounterEditPage() {
  const { id } = useParams();
  const pageMeta = usePageMeta({
    title: 'Edit Encounter | HMS',
    breadcrumbs: [
      { label: 'Encounters', path: '/encounters' },
      { label: 'Encounter Details', path: `/encounters/${id}` },
      { label: 'Edit', path: `/encounters/${id}/edit` },
    ],
  });

  return (
    <PageShell>
      {pageMeta}
      <div className="mx-auto max-w-2xl space-y-4 p-3 sm:p-5">
        <PageHeader
          title="Edit Encounter"
          wrap={false}
          className="border-none bg-transparent p-0"
        />
        <EncounterForm isEditing={true} />
      </div>
    </PageShell>
  );
}
