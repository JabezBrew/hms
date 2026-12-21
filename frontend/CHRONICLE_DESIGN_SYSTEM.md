# Ossal design system

Ossal is the product name. This guide covers the shared HMS interface and
Patient Chronicle, the workspace for reading and documenting care.

A clinician opening a chart should be able to identify the patient, see urgent
information and start the next task without scrolling past a page introduction.
On a worklist, the same priority goes to finding the right row and acting on it.

[Choose a surface](#choose-a-surface) · [Visual foundations](#visual-foundations) ·
[Pages and worklists](#pages-and-worklists) · [Patient Chronicle](#patient-chronicle) ·
[Forms and overlays](#forms-and-overlays) · [Feedback](#feedback) ·
[Review](#review)

## Choose a surface

| Task | Start here | Keep in view |
| --- | --- | --- |
| Find or register a patient | [Patient Registry](src/features/patients/pages/PatientChronicleListPage.jsx) | Search, filters and enough identity information to distinguish matches |
| Compare items or manage a queue | [Shared page components](src/shared/components/page/) and [BoardUI Table](src/shared/components/boardui/Table.jsx) | Row identity, relevant status and the next allowed action |
| Review a patient's care | [Patient Chronicle](src/features/patients/chronicle/PatientChroniclePageContent.jsx) | Identity, allergies, visit scope and recent observations |
| Document care or place an order | A [registered Chronicle workspace](src/features/patients/chronicle/workspaceRegistry.js) | The patient and encounter receiving the change, the draft and the submit action |
| Confirm a consequential change | A [dialog](src/components/ui/dialog.jsx) in the owning workflow | What will change, the affected item and a way back |

Keep patient clinical data in Chronicle or panels launched from it. The
[patient routes](src/features/patients/routes.js) distinguish the patient entry
point, demographic profile and clinical record. A new clinical task belongs
inside that record. Keep operational queues focused on their own work.

### Component sources

Use [BoardUI](https://www.boardui.com/) as the primary source for new components.
Check the [shared primitives](src/components/ui/README.md) and
[existing adaptations](src/shared/components/boardui/) first. Reuse their
keyboard, focus and state handling. Keep feature logic in the owning feature.

When adapting a component, map its [color roles](https://www.boardui.com/components/color)
and [type styles](https://www.boardui.com/components/typography) to the local
theme. Scope additions to the component. Preserve the app's fonts, reset and
light and dark themes. The [Table adaptation notes](src/shared/components/boardui/README.md)
show how to record upstream provenance and local differences.

## Visual foundations

Use the [Ossal logo](src/components/OssalLogo.jsx) in the shell and the
[joined O](public/favicon-ossal.svg) for the app icon. Let the page heading
name the task. [Page metadata](src/shared/hooks/usePageMeta.jsx) adds the
Ossal suffix to the browser title.

### Type and density

| Role | Utility and face | Application |
| --- | --- | --- |
| Display | `font-display` · Timeless Serif | Page titles and patient names. Let long names wrap. |
| Interface | `font-sans` or `font-heading` · Timeless | Clinical prose, headings within a page, navigation, labels and actions |
| Data | `font-mono` · IBM Plex Mono | Identifiers, codes, times and compact readings. Use `tabular-nums` to align numbers in the interface face. |

The [self-hosted fonts](public/assets/hms-fonts-20260522.css) use two historical
aliases. `--font-fraunces` resolves to Timeless Serif and `--font-dm-sans` to
Timeless. Use the role utilities in new markup.

- [PageHeader](src/shared/components/page/PageHeader.jsx) sets the default title
  at 26 px and 30 px from `sm`. Its `lg` size uses 30 px and 36 px. Use one
  page heading and short, sentence-case section headings. Omit descriptions
  that repeat the heading. Reserve metadata for useful context such as a date.
- Align page content to the header with `px-4 sm:px-6`. Group related controls
  with `gap-2`. In a dense summary, use aligned rows and fine dividers. Reserve
  a separate card for a group that needs its own scope or actions.
- [Inputs](src/components/ui/field-classes.js) and default
  [buttons](src/components/ui/button-variants.js) use `h-10` and 10 px corners.
  The compact button uses `h-8`. Save space by removing repeated labels and
  excess padding before reducing text or touch targets.
- Start with a single column. Use `sm` (40 rem), `md` (48 rem) and `lg` (64 rem)
  for page layout. Inside a split view, size components to their container.
  Give flexible children `min-w-0` and let controls wrap before they overlap.

### Color and surfaces

[Base CSS](src/index.css) defines the values for both themes.
[Theme CSS](src/theme.css) maps them to Tailwind utilities.
[Workspace CSS](src/workspace.css) loads the remaining utilities after the
public entry. Use the semantic pairs below so foregrounds change with surfaces.

| Role | Utilities | Light / dark surface |
| --- | --- | --- |
| Canvas | `bg-background text-foreground` | `#f5f6f2` / `#0f1715` |
| Navigation | `bg-sidebar text-sidebar-foreground` | `#fafaf7` / `#141f1c` |
| Workspace and cards | `bg-card text-card-foreground` | `#ffffff` / `#172421` |
| Menus | `bg-popover text-popover-foreground` | `#ffffff` / `#1a2925` |
| Primary action | `bg-primary text-primary-foreground` | `#196b5b` / `#44b59e` |
| Secondary action | `bg-secondary text-secondary-foreground` | `#e5f1e9` / `#1e2f2b` |
| Destructive action | `bg-destructive text-destructive-foreground` | `#9c315e` / `#e06b97` |

River Teal marks the primary action. Use `border-border` for separators,
`border-input` for fields and `ring-ring` for keyboard focus. Use
`text-muted-foreground` for supporting detail. The floating sidebar and paper
sheet use the 24 px panel radius. Below 768 px the sheet meets the screen
edges and loses its shadow. Keep that framing in the shell.

### Status and emphasis

| Meaning | Badge utility | Example |
| --- | --- | --- |
| Needs attention | `badge-chronicle-amber` | Pending review |
| Confirmed positive outcome | `badge-chronicle-emerald` | Completed |
| Critical or high-risk exception | `badge-chronicle-rose` | Critical result |
| Informational state | `badge-chronicle-sky` | In transit |

Use the badge's paired foreground, background and border. Include a readable
label with every status. Reserve badges for distinctions that affect a decision.
An entry's [timeline color](src/components/chronicle/timelineEntryFrameUtils.js)
identifies its type. Convey urgency separately in text. Keep units with readings
and label chart series so they remain distinguishable without color.

## Pages and worklists

The app shell owns the viewport. [PageShell](src/shared/components/page/PageShell.jsx)
is transparent and full width. Let the content own its padding and avoid a
second viewport-height wrapper. Render the value returned by `usePageMeta`.
Use a short title and name the action explicitly.

```jsx
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/shared/components/page/PageHeader'
import { PageShell } from '@/shared/components/page/PageShell'
import { usePageMeta } from '@/shared/hooks/usePageMeta'

export function PatientDirectory({ onRegister, children }) {
  const meta = usePageMeta({
    title: 'Patients',
    breadcrumbs: [{ label: 'Patients', path: '/patients' }],
  })

  return (
    <PageShell>
      {meta}
      <PageHeader
        title="Patients"
        actions={onRegister && <Button onClick={onRegister}>Register patient</Button>}
      />
      <div className="min-w-0 px-4 py-4 sm:px-6">{children}</div>
    </PageShell>
  )
}
```

Pass the action only when permitted. Keep search and filters near the rows
they affect. Preserve them during refresh. Use a safe enum for a persistent
tab and keep search text and patient details out of the URL.

### Tables

- Use the local [BoardUI Table](src/shared/components/boardui/Table.jsx) for
  an interactive grid. Give it an accessible name, an `isRowHeader` column and
  stable opaque row IDs. Keep the direct React Aria collection exports.
  Set `selectionMode="none"` when the task only opens details.
- [Default rows](src/shared/components/boardui/table.css) use 14 px type on
  a 20 px line with 10 × 12 px cell padding. `size="sm"` uses 13 px type on
  an 18 px line with 6 × 10 px padding. Align comparable values and keep
  row actions keyboard reachable.
- The adapter includes [TableViewport](src/components/ui/TableViewport.jsx).
  Let a wide table scroll locally. Use `stickyColumn={1}` for identity in the
  first column. Preserve scroll controls and check focused actions clear the
  pinned cell. If a narrow view stacks rows, retain the same identity,
  status, history and permitted actions.
- Keep search, sort and pagination on the server. Debounce searches, pass
  `AbortSignal` through the request and ignore cancellations. Virtualize long
  lists. A partial page cannot establish a total or a global sort order.

## Patient Chronicle

The [record layout](src/features/patients/chronicle/PatientChroniclePageContent.jsx)
and [responsive rules](src/features/patients/chronicle/chronicle.css) adapt to
the space left by the ward list, editor and panels.

1. **Identify the patient.** Keep the name, identifier, allergy warnings and
   permitted actions together in [PatientIdentityHero](src/components/chronicle/PatientIdentityHeroSections.jsx).
   “No allergies listed” describes the record. It cannot confirm absence of
   allergies. Show summary or emergency access beside identity once.
2. **Show the current situation.** Place the [vitals strip](src/features/patients/chronicle/ChronicleVitalsStrip.jsx)
   near identity. Fit readings to the chart's width. Keep problems, medications,
   allergies and investigations scannable in the [summary](src/components/chronicle/ClinicalSummarySidebar.jsx).
   In [Recent Labs](src/components/chronicle/ChartSummaryLists.jsx), show the
   latest reading in the row. Open the trend and order details beside it.
   Keep **History** available for the full authorized sequence.
3. **Make history easy to follow.** Start with the active encounter. Keep visit,
   time, author and event type visible where available. Let users expand earlier
   entries, filter the timeline and reach all history. Preserve amendments and
   their source versions. New notes use `doctor_note`, `nursing_note` or
   `allied_health_note`. SOAP and ward round are templates.
4. **Keep the destination explicit.** Reading an older visit must never redirect
   a new note or order. Use the [confirmed write target](src/features/patients/chronicle/chronicleWriteTarget.js).
   Block submission if the current encounter is ambiguous or closed. An
   amendment addresses its original note and expected version.

| Available space | Reading | Writing a note |
| --- | --- | --- |
| `lg` and above | Summary beside timeline when space is available | Keep chart and draft side by side. Yield secondary panes to the active task. |
| `md` to below `lg` | Switch between **Chronicle** and **Summary** | Fit the split view to the remaining chart width. |
| Below `md` | Keep identity and warnings above the view switch | Switch to the chart and use **Return to draft**. Preserve reading position and editor selection. |

Keep the editor mounted when opening an order. Each form owns its own
submission and recovery. Saving a note cannot place the order. The
[authenticated note draft](src/features/patients/chronicle/README.md) lives in
memory and is lost on hard reload. Recheck access before restoring it.

## Forms and overlays

- Give fields visible labels, units where relevant and associated error text.
  Use the default button for the primary action, `outline` or `ghost` for
  Cancel and Close, and `destructive` for a destructive consequence. Give
  icon-only buttons an accessible name. Use Lucide icons for recognizable
  actions and hide decorative icons from assistive technology. Keep essential
  actions visible on touch and keyboard focus.
- Register clinical panels in the [workspace registry](src/features/patients/chronicle/workspaceRegistry.js).
  [Workspace routing](src/features/patients/chronicle/useChronicleWorkspaceRouting.js)
  coordinates the active panel with [useMultipleSlideOvers](src/hooks/useSlideOver.js).
  Preserve the previous navigation state and return focus to the opener.
- Let long form bodies scroll while the heading and footer actions remain
  reachable. Check the on-screen keyboard, bottom safe area and incoming
  notifications. A modal must contain focus. A split editor must still allow
  interaction with its adjacent chart.
- Use [WorkflowSteps](src/components/ui/workflow-steps.jsx) for navigable steps.
  `currentStep` and `onStepClick` are one-based. Route clicks and shortcuts
  through the same validation. Scope `useWorkflowKeyboard` to the active panel
  with `scopeRef`. Keep Tab for focus and offer visible Back and Next controls.
  When enabled, Page Up and Page Down move between steps, Ctrl or Command
  plus 1–9 jumps to a step, and Escape requests close.

[UI_Z_INDEX](src/components/ui/zIndex.js) defines the stacking order from
base (10) to sticky (40), slide-over (100), popover (200), modal (300) and
toast (400). Shared selects, dropdowns and popovers already use
`POPOVER_OVERLAY`. A [generic dialog](src/components/ui/dialog.jsx) defaults
to `z-50`. For a confirmation above a panel, check both backdrop and content
in their actual portal. Test that Escape closes the topmost layer first.

## Feedback

| Situation | What the user should see |
| --- | --- |
| First load | A stable shell and one loading announcement. Defer heavy charts and secondary panels. |
| Refresh | Keep authorized content in place and label it “Updating…” until current. Prevent actions on obsolete rows. |
| Empty | Distinguish “No orders yet” from “No orders match these filters”. Offer Clear filters when relevant. |
| Read failed | Name the affected section and offer Retry. Keep unaffected work usable. |
| Access pending or denied | Hide protected content until authorized. Show a distinct access state and only offer emergency access when eligible. |
| Saving | Show progress at the action, prevent duplicate submission and keep the draft. |
| Outcome unknown | Say “Save unconfirmed”. Follow the workflow's recovery path before offering another submission. |
| Confirmed | Update the affected row or entry. Keep persistent warnings in context even after a toast disappears. |

Use [PageState](src/shared/components/page/PageState.jsx) for `loading`,
`empty` and `error`. Set `fullHeight={false}` inside a section. A function
passed as `action` renders Retry. Pass an element for a different action.

Use [current permissions](src/features/patients/chronicle/clinicalPermissions.js)
for full detail and each action separately. Summary access only exposes
authorized summaries. Keep restricted content unmounted. Follow the
[realtime policy](../docs/performance/realtime-delta-optimistic-ui-policy.md)
for updates and recovery. Keep patient information out of titles, breadcrumbs,
logs, telemetry, cache keys, persistent browser storage and test evidence.

Use motion to show what changed. A brief `animate-vital-update` can draw
attention to a new reading. Keep the value and timestamp readable after it
ends. Respect reduced motion and avoid delaying work with staggered entrances.

## Review

Use synthetic data. Check the actual task from entry to completion.

- At phone, tablet and laptop widths, try long names, large values, zoom and
  the narrowest split view. Check for clipped units, hidden warnings, covered
  actions and page-wide horizontal scrolling.
- In light and dark themes, verify text, status labels, focus rings and invalid
  fields. With reduced motion, confirm every change is still understandable.
- Use touch and keyboard. Navigate grid cells with arrows, reach row actions,
  open a menu inside a panel, dismiss it and verify focus returns correctly.
- Exercise empty, slow, failed, denied and reconnect states. Switch patients
  and verify that no prior record or draft appears without renewed access.
- Measure time to the first useful action and the response to interaction on
  a constrained connection. Follow the [frontend checks](README.md) and
  [performance budgets](../docs/performance/performance-budget.md).
