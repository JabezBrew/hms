import LabOrderForm from '@/components/laboratory/LabOrderForm';
import { buildChronicleWorkspaceProps, canMountChronicleWorkspace } from './workspaceRegistry';

// This is a sibling of the note editor. Its callbacks only refresh Chronicle
// and dismiss the order, never the note or its review controller.
export default function ChronicleNoteOrderPanel({ workspaceContext }) {
  const order = workspaceContext.noteOrder;
  if (!order || !canMountChronicleWorkspace('labs', workspaceContext)
    || !canMountChronicleWorkspace('note', workspaceContext)) return null;
  const props = buildChronicleWorkspaceProps('labs', workspaceContext);
  return <LabOrderForm {...props} {...order} besideDraft />;
}
