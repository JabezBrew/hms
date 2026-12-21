import { Navigate, useParams } from 'react-router-dom';
import { useEncounterHandoff } from '@/features/encounters/hooks/useEncounterQueries';
import { getEncounterChroniclePath } from '@/components/encounters/encounterDetailUtils';
import { PageState } from '@/shared/components/page/PageState';
import { validId } from '../model';

export default function ClinicalNoteHandoff({ openNote = true }) {
  const { id } = useParams();
  const query = useEncounterHandoff(validId(id) ? id : null);
  if (!validId(id)) return <PageState variant="error" title="Invalid encounter link" />;
  if (query.isError) return <PageState variant="error" title="Encounter unavailable" description="The authorized patient context could not be confirmed. Open the patient from the registry or your care list." action={() => query.refetch()} />;
  if (!query.isFetchedAfterMount || query.isFetching) return <PageState variant="loading" title="Opening Patient Chronicle" />;
  const path = query.data?.id === id && getEncounterChroniclePath(query.data);
  if (!path) return <PageState variant="error" title="Patient context unavailable" description="Open the patient’s Chronicle from the registry or your care list." />;
  const action = openNote && query.data.v2_status === 'in_progress' ? '&action=add_note' : '';
  return <Navigate replace to={path + action} />;
}
