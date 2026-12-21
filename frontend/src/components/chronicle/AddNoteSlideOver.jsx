import { SlideOver } from '@/components/ui/SlideOver';
import { useRef } from "react";

import { AddNoteWorkflowPanel } from "./AddNoteSlideOverSections";
import { useAddNoteSlideOverController } from "./useAddNoteSlideOverController";
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import ClinicalNoteWorkspace from '@/features/clinical-notes/components/ClinicalNoteWorkspace';

function buildContentKey({ open, patientId, editNoteId, initialTemplate }) {
  if (!open) {
    return 'closed';
  }

  return [
    'open',
    patientId || 'unknown-patient',
    editNoteId || 'new-note',
    initialTemplate?.id || 'manual-template',
  ].join(':');
}

/**
 * AddNoteSlideOver - Split-screen panel for creating/editing clinical notes.
 * PatientChroniclePage owns placement; this component keeps note creation in the chronicle surface.
 */
const AddNoteSlideOver = ({
  open,
  onClose,
  patient,
  encounter = null,
  onNoteCreated,
  initialTemplate = null,
  initialData = null,
  noteDraftOverrides = null,
  noteChart,
  noteGuard,
  renderMobileContextDock,
  editNoteId = null,
  admissionId = null,
  wardId = null,
}) => {
  const panelRef = useRef(null);
  if (isRustV2ApiMode()) return <ClinicalNoteWorkspace {...{ open, onClose, patient, encounter, onNoteCreated, noteDraftOverrides, admissionId, wardId, noteChart, noteGuard, renderMobileContextDock }} />;
  const patientId = patient?.local_data?.id || patient?.id;
  const contentKey = buildContentKey({ open, patientId, editNoteId, initialTemplate });

  return (
    <SlideOver open={open} customLayout title="Add note"
      panelRef={panelRef} data-chronicle-split=""
      size="wide">
      <AddNoteSlideOverContent
        key={contentKey}
        panelRef={panelRef}
        open={open}
        onClose={onClose}
        patient={patient}
        patientId={patientId}
        encounter={encounter}
        onNoteCreated={onNoteCreated}
        initialTemplate={initialTemplate}
        initialData={initialData}
        noteDraftOverrides={noteDraftOverrides}
        editNoteId={editNoteId}
      />
    </SlideOver>
  );
};

function AddNoteSlideOverContent(props) {
  const panelProps = useAddNoteSlideOverController(props);

  return <AddNoteWorkflowPanel {...panelProps} />;
}

export default AddNoteSlideOver;
export { AddNoteSlideOver };
