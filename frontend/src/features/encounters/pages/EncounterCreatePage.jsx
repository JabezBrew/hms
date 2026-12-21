import { EncounterForm } from '@/components/encounters/EncounterForm';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { usePageMeta } from '@/shared/hooks/usePageMeta';

export default function EncounterCreatePage() {
  const pageMeta = usePageMeta({
    title: 'New Encounter | HMS',
    breadcrumbs: [
      { label: 'Encounters', path: '/encounters' },
      { label: 'New Encounter', path: '/encounters/new' },
    ],
  });

  return (
    <PageShell>
      {pageMeta}
      <div className="mx-auto max-w-2xl space-y-4 p-3 sm:p-5">
        <PageHeader
          title="New Encounter"
          wrap={false}
          className="border-none bg-transparent p-0"
        />
        <EncounterForm />
      </div>
    </PageShell>
  );
}
