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
      <div className="space-y-6 p-6">
        <PageHeader
          title="Edit Encounter"
          description="Update the details of this encounter"
          wrap={false}
          className="border-none bg-transparent p-0"
          titleClassName="text-3xl"
        />
        <EncounterForm isEditing={true} />
      </div>
    </PageShell>
  );
}
