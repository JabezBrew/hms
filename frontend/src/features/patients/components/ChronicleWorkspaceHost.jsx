import { lazy, Suspense, useEffect, useState } from 'react';
import { buildChronicleWorkspaceProps, canMountChronicleWorkspace, chronicleWorkspaceLoaders } from '@/features/patients/chronicle/workspaceRegistry';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import MobileWorkspaceContextDock from '@/features/patients/components/MobileWorkspaceContextDock';
import { ownsModalContextDock, useWorkspaceDialogFocus } from './workspaceDialogFocus';

const chronicleWorkspaceComponents = Object.freeze(Object.fromEntries(
  Object.entries(chronicleWorkspaceLoaders).map(([id, loader]) => [id, lazy(loader)]),
));
const retainedIds = ['fluids', 'handover', 'note', 'noteTemplatePreview', 'admissionAdvisory', 'admissionMove', 'medicationCourses', 'referralResponse', 'consultation'];
// These panels reserve space for Context alongside their own actions. A
// floating trigger otherwise covers form inputs or the last visible row.
const inlineContext = new Set(['vitals', 'fluids', 'handover', 'trends', 'treatmentSheet', 'insurance', 'medicationHistory']);
function useRetainedClinicalWorkspaces(activeWorkspace, context) {
  const [visited, setVisited] = useState([]);
  const active = isRustV2ApiMode() && retainedIds.includes(activeWorkspace)
    && canMountChronicleWorkspace(activeWorkspace, context) ? activeWorkspace : null;
  // A first authorized visit loads the panel; ordinary close keeps only its
  // controller. Revoked proof unmounts it immediately. No form loads before visit.
  useEffect(() => {
    if (active) setVisited((old) => old.includes(active) ? old : [...old, active]);
  }, [active]);
  return retainedIds.filter((id) => isRustV2ApiMode() && canMountChronicleWorkspace(id, context)
    && (visited.includes(id) || active === id));
}
function RetainedWorkspace({ id, activeWorkspace, context, inlineDock }) {
  const Component = chronicleWorkspaceComponents[id];
  const props = buildChronicleWorkspaceProps(id, context);
  const modalContext = ownsModalContextDock(id) || (id === 'note' && Boolean(context.noteChart));
  const renderMobileContextDock = modalContext && activeWorkspace === id && context.mobileContext
    ? returnFocusRef => <MobileWorkspaceContextDock key={id} activeWorkspace={id} context={context.mobileContext} triggerPlacement="embedded" returnFocusRef={returnFocusRef} /> : null;
  const contextProps = modalContext
    ? { renderMobileContextDock, workspaceReturnFocus: context.workspaceReturnFocus, workspaceFocusCycle: context.workspaceFocusCycle }
    : activeWorkspace === id && inlineDock ? { renderMobileContextDock: inlineDock } : {};
  return props ? <Component {...props} open={activeWorkspace === id} {...contextProps} /> : null;
}
function retainedKey(id, context) {
  if (id === 'admissionMove') return id;
  const ordinaryNote = id === 'note' && !context.noteDraft?.medicalSummaryCase;
  const ward = ordinaryNote ? context.writableWardId : context.selectedWardId;
  return `${id}:${ward || ''}`;
}
function DeniedWorkspace({ onClose, workspaceReturnFocus, workspaceFocusCycle, managedFocus }) {
  const focus = useWorkspaceDialogFocus(workspaceReturnFocus, true, workspaceFocusCycle);
  return <Dialog open onOpenChange={(next) => { if (!next) onClose?.(); }}>
    <DialogContent {...(managedFocus ? { ref: focus.ref, onCloseAutoFocus: focus.onCloseAutoFocus, 'aria-modal': 'true' } : {})}><DialogHeader><DialogTitle>Clinical workspace unavailable</DialogTitle><DialogDescription>Current patient clinical access and permission for this action could not be confirmed. Close this panel and refresh your access.</DialogDescription></DialogHeader><Button variant="outline" onClick={onClose}>Close</Button></DialogContent>
  </Dialog>;
}
const ChronicleWorkspaceHost = ({ activeWorkspace, workspaceContext }) => {
  const retained = useRetainedClinicalWorkspaces(activeWorkspace, workspaceContext);
  const denied = activeWorkspace && !canMountChronicleWorkspace(activeWorkspace, workspaceContext);
  const active = !denied && !retained.includes(activeWorkspace) ? activeWorkspace : null;
  const Component = chronicleWorkspaceComponents[active];
  const props = Component ? buildChronicleWorkspaceProps(active, workspaceContext) : null;
  if (!denied && !retained.length && !props) return null;
  const showDock = activeWorkspace && !denied && workspaceContext.mobileContext
    && !ownsModalContextDock(activeWorkspace) && !(activeWorkspace === 'note' && workspaceContext.noteChart);
  const inlineDock = showDock && isRustV2ApiMode() && inlineContext.has(activeWorkspace)
    ? () => <MobileWorkspaceContextDock activeWorkspace={activeWorkspace} context={workspaceContext.mobileContext} triggerPlacement="inline" />
    : undefined;
  return <Suspense fallback={null}>
    {denied && <DeniedWorkspace onClose={workspaceContext.onClose} workspaceReturnFocus={workspaceContext.workspaceReturnFocus} workspaceFocusCycle={workspaceContext.workspaceFocusCycle} managedFocus={ownsModalContextDock(activeWorkspace)} />}
    {retained.map((id) => <RetainedWorkspace key={retainedKey(id, workspaceContext)} id={id} activeWorkspace={activeWorkspace} context={workspaceContext} inlineDock={inlineDock} />)}
    {Component && props && <Component {...props} {...(inlineDock && { renderMobileContextDock: inlineDock })} />}
    {showDock && !inlineDock && <MobileWorkspaceContextDock key={activeWorkspace} activeWorkspace={activeWorkspace} context={workspaceContext.mobileContext} />}
  </Suspense>;
};
export default ChronicleWorkspaceHost;
