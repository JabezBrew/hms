# Chronicle Components

Status: active
Owner: Frontend Clinical UI Engineering
Last reviewed: 2026-06-01
Scope: Patient Chronicle shared UI components and slide-over workflows.

## Purpose

`src/components/chronicle/` contains reusable Patient Chronicle UI: identity,
timeline entries, clinical sidebars, note and vitals slide-overs, medication
dialogs, treatment panels, and workflow steps. Feature-level route
orchestration lives in `src/features/patients/chronicle/`.

## Component Map

| Area | Components |
| --- | --- |
| Identity and context | `PatientIdentityHero*`, `PatientChronicleCard*`, `PatientCareTeamCard`, `ClinicalSummarySidebar`. |
| Timeline | `TimelineEntry*`, `ChronicleNoteBody`, `DiffRenderer`, `timelineEntryFrameUtils.js`. |
| Notes and consultations | `AddNoteSlideOver*`, `EditNoteSlideOver`, `NoteDetailModal`, `NoteHistoryModal`, `CopyNoteModal`, `NoteTypeSelector`, `ConsultationSlideOver*`, `NoteWorkflowSteps`, `consultation-steps/*`. |
| Vitals and trends | `AddVitalsSlideOver*`, `TrendReviewSlideOver*`, `ClinicalTrendLineChart`. |
| Medications and treatment | `AddPrescriptionSlideOver*`, `PrescriptionActionsDialog*`, `MedicationHistorySlideOver`, `TreatmentSheetSlideOver`. |
| Discharge | `DischargeSlideOver`, `discharge-steps/*`. |
| Billing/coverage inside Chronicle | `PatientInsuranceSlideOver*`. |
| Access and workflow primitives | `BreakGlassDialog`, `DynamicWorkflowStep`, `useAddNoteSlideOverController.js`, `chronicleNoteUtils.js`. |

## Floating timeline references

Use [TimelineWindow](../ui/TimelineWindow.jsx) when a clinician needs to keep
a timeline item open while reading the chart or working in a slide-over.
Keep authorization, fetching, paging and clinical content in the feature.
Mount the window only while the current patient and permissions allow it.

```jsx
import { TimelineWindow } from '@/components/ui/TimelineWindow';
import { useTimelineWindow } from '@/components/ui/timeline-window/windowTrigger';

function TrendAction({ entry, patientId }) {
  const { open, setOpen, focusKey } = useTimelineWindow();
  return <>
    <button type="button" aria-haspopup="dialog" aria-expanded={open}
      onClick={() => setOpen(true)}>Compare</button>
    {open && (
      <TimelineWindow title={entry.title} kind="lab-history" entryId={entry.id}
        size="table" focusKey={focusKey} onClose={() => setOpen(false)}>
        <LabHistory patientId={patientId} entry={entry} />
      </TimelineWindow>
    )}
  </>;
}
```

- Use a static `kind` and the source row's opaque `entryId`. The window
  keeps its own layout and holds its row in a virtualized list until close.
  Never pass titles, patient identifiers or clinical text as preference keys.
- Mount one trigger per entry. A repeat click restores and focuses that
  window. Separate entries can stay open together. Leave placement,
  dragging, resizing, minimizing, stacking and Escape to the shared window.
  [NoteWindows](NoteWindows.jsx) also demonstrates controlled minimization.
- The Chronicle ESLint rules flag separate dialog imports, portals and
  custom dialog markup. Use the shared window for new reference views and
  reserve `AlertDialog` for blocking safety confirmations.
- Supply optional `icon`, `description` and `actions` alongside the title.
  Fit content to the window. [LabComparison](LabComparison.jsx) adjusts date
  columns to its available width and [NoteDetailModal](NoteDetailModal.jsx)
  supplies observation details.

## Invariants

- Components may render clinical data but should not fetch it directly when a
  feature hook owns the query.
- Do not put clinical text, names, MRNs, accessions, or raw URLs in logs,
  telemetry, test names, or query keys.
- Slide-overs should remain Patient Chronicle actions unless the product
  explicitly defines another clinical home.
- Components that render long lists or trends should use lazy/deferred rendering
  when they are not needed for first useful view.

## Verification

Run from `frontend/`:

```bash
npm run test -- chronicle
```
