import { EncounterDetail } from '@/components/encounters/EncounterDetail';
import { useParams } from 'react-router-dom';
import { useEncounter } from '@/features/encounters/hooks/useEncounterQueries';
import { PageShell } from '@/shared/components/page/PageShell';
import { usePageMeta } from '@/shared/hooks/usePageMeta';

export default function EncounterDetailPage() {
  const { id } = useParams();
  const { data: encounter, isLoading, isError } = useEncounter(id);

  const pageMeta = usePageMeta({
    title: 'Encounter Details | HMS',
    breadcrumbs: [
      { label: 'Encounters', path: '/encounters' },
      { label: 'Encounter Details', path: `/encounters/${id}` },
    ],
  });

  return (
    <PageShell>
      {pageMeta}
      <EncounterDetail key={id} encounter={encounter} loading={isLoading} isError={isError} />
    </PageShell>
  );
}
