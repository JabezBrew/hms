# Patient Chronicle Feature Internals

Status: active
Owner: Frontend Clinical Workflow Engineering
Last reviewed: 2026-12-15
Scope: patient Chronicle page orchestration, timeline data, workspace routing, break-glass, and visit scope.

## Purpose

This directory owns the feature-level orchestration for `PatientChroniclePage`.
It is the frontend home for patient clinical data. The shared visual slide-overs
and timeline components live in `src/components/chronicle/`; this directory
connects them to route state, Rust V2 API hooks, workspace actions, and access
states.

## Module Map

| Module | Owns |
| --- | --- |
| `PatientChroniclePageContent.jsx` | page composition for identity, sidebar, timeline, and workspace host. |
| `ChronicleLoadingState.jsx`, `ChronicleErrorState.jsx`, `ChronicleAccessDeniedState.jsx` | route-level loading, error, and denied states. |
| `ChronicleTimelinePanel.jsx`, `ChronicleTimelineEntries.jsx` | timeline container and entry rendering orchestration. |
| `useChroniclePatientRecord.js` | patient record retrieval for Chronicle. |
| `useChronicleTimelineData.js`, `useChronicleTimelineExpansion.js`, `useChronicleTimelineViewModel.js` | timeline query/view-model behavior and expansion state. |
| `useChronicleSidebarData.js` | sidebar data assembly. |
| `useChronicleBreakGlassAccess.js` | emergency access workflow state. |
| `useChronicleVisitScope.js`, `visitScopeUtils.js` | active visit/admission scope resolution. |
| `useChronicleRouteState.js`, `useChronicleRouteActions.js` | route-derived state and route actions. |
| `useChronicleWorkspaceActions.js`, `useChronicleWorkspaceRouting.js`, `workspaceRegistry.js` | slide-over/workspace registry and URL-driven workspace behavior. |
| `useChronicleOnboardingEvents.js` | onboarding event integration for Chronicle. |
| `chronicleEncounterUtils.js` | encounter-specific Chronicle helpers. |
| `chronicleWriteTarget.js` | Current writable context, independent of the visit being read. |
| `ChronicleNoteOrderPanel.jsx` | Independent order form beside a mounted note editor. |
| `ward-round/` | read-only completed rounds in Patient Chronicle. |

## Reading and documenting

The active encounter opens first. Other visits expand in place. All history
uses the server cursor across visits. Type and search apply independently to
each range. The first visible note uses an authorized detail read. Earlier
notes expand on demand. Amendment links load the exact version pair.

Creating or copying a note uses the current patient and the open encounter
confirmed by startup. An ambiguous or closed context cannot supply the target.
Amendment always addresses the source note and its expected version.
The authenticated note session retains drafts in memory only. Switching patients
requires a new access decision before restoration. A hard reload loses text.
Opaque write recovery remains separate from draft contents.

The order form owns its submission and recovery. Returning to the draft
restores the editor selection and scroll position. A note submission cannot
dispatch an order. On narrow screens the chart and draft remain mounted while
the clinician switches between them.

## Invariants

- Do not add standalone clinical patient-data pages. Patient clinical actions
  should remain here or in panels launched from this page.
- Query keys and browser events must not contain MRNs, names, raw URLs, or
  free-text clinical values.
- Break-glass and access-denied states must be explicit; do not silently fall
  back to partial clinical views.
- Heavy timeline or chart work should be deferred until the shell and identity
  context are useful.
- Preserve AbortSignal behavior through any list or timeline fetch helper.

## Verification

Run from `frontend/`:

```bash
npm run test -- PatientChroniclePage
npm run test -- workspaceRegistry visitScopeUtils
```

Current Rust startup `permissions` is authoritative for full-clinical presentation
and the individual add-note, record-vitals and prescribe actions. Summary access
keeps authorized timeline titles/status/dates, medication/vital/lab summaries and
scalar vital trends; note bodies, note focus/copy/edit, prescription detail/actions
and full nursing/history workspaces do not mount without the corresponding proof.
An absent proof fails closed. Clinical writes are not inferred from a data class
or an admin role. The page uses the existing sanitized authorization/transport
scope to discard copied UI state on authority changes; mounted startup reads still
reconfirm current access. Summary trend views disable fluid queries and tabs.
