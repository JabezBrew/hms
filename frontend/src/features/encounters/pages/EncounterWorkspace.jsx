import { useParams } from 'react-router-dom';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { useEncounter } from '@/features/encounters/hooks/useEncounterQueries';
import { usePatient } from '@/features/patients/hooks/usePatientQueries';
import { SmartNoteEditor } from '@/components/encounter/SmartNoteEditor';
import { ReviewOfSystems } from '@/components/encounter/ReviewOfSystems';
import { SentenceBuilder } from '@/components/ordering/SentenceBuilder';
import { getEncounterPatientId } from '@/components/encounters/encounterDetailUtils';
import { PatientHeader } from '@/components/patient/PatientHeader';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

function EncounterDrafts() {
  return (
    <div className="space-y-3">
      <p className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm">
        <strong>Temporary drafts.</strong> Leaving this page clears your work. Use Patient Chronicle to record care.
      </p>
      <Tabs defaultValue="note" className="gap-3">
        <TabsList aria-label="Draft tools" className="h-auto flex-wrap">
          <TabsTrigger value="note">Clinical Note</TabsTrigger>
          <TabsTrigger value="ros">Review of Systems</TabsTrigger>
          <TabsTrigger value="orders">Orders &amp; Plan</TabsTrigger>
        </TabsList>
        <TabsContent value="note" forceMount className="data-[state=inactive]:hidden">
          <SmartNoteEditor />
        </TabsContent>
        <TabsContent value="ros" forceMount className="data-[state=inactive]:hidden">
          <ReviewOfSystems />
        </TabsContent>
        <TabsContent value="orders" forceMount className="data-[state=inactive]:hidden">
          <SentenceBuilder />
        </TabsContent>
      </Tabs>
    </div>
  );
}

export default function EncounterWorkspace() {
  const { id } = useParams();
  const { data: encounter, isLoading, isError, refetch } = useEncounter(id);
  const patientId = !isError && encounter?.id && String(encounter.id) === id ? getEncounterPatientId(encounter) : null;
  const patient = usePatient(patientId);
  const profileId = patient.data?.id || patient.data?.local_data?.id;
  const pageMeta = usePageMeta({
    title: 'Encounter Workspace | HMS',
    breadcrumbs: [
      { label: 'Encounters', path: '/encounters' },
      { label: 'Encounter Details', path: `/encounters/${id}` },
      { label: 'Workspace', path: `/encounters/${id}/workspace` },
    ],
  });

  return (
    <PageShell>
      {pageMeta}
      {isLoading ? (
        <PageState variant="loading" title="Opening encounter" />
      ) : !patientId ? (
        <PageState
          variant="error"
          title="Encounter unavailable"
          description="The patient for this encounter could not be confirmed."
          action={() => refetch()}
        />
      ) : (
        <div className="mx-auto max-w-5xl space-y-4 px-3 pb-5 sm:px-5">
          <PatientHeader
            encounter={encounter}
            patient={!patient.isError && profileId === patientId ? patient.data : null}
          />
          <EncounterDrafts key={`${id}:${patientId}`} />
        </div>
      )}
    </PageShell>
  );
}
