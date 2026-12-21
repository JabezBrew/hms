# Ossal design system

Ossal is the product name. This guide defines the shared HMS interface,
role-based workspaces and Patient Chronicle, the workspace for reading and
documenting care.

Most clinical software fails through fragmentation: clinicians lose sight of
the patient record every time they open a form, and staff bounce across pages
to finish one routine task. Ossal is designed to feel **calm, fast and
effortless**—keeping live clinical and operational context in view while you
act.

[Design principles](#design-principles) · [Choose a surface](#choose-a-surface) ·
[Role workspaces](#role-workspaces) · [Visual foundations](#visual-foundations) ·
[Pages and worklists](#pages-and-worklists) · [Patient Chronicle](#patient-chronicle) ·
[Forms and overlays](#forms-and-overlays) · [Feedback](#feedback) ·
[Review](#review)

## Design principles

1. **Stay in context — no click ping-pong.** Never send a clinician or operator
   to a separate full page when they need the chart or queue in sight to finish
   the task. Open the work beside the record, or act directly in place.
2. **Interactive reference beside active work.** Clinical and queue slide-overs
   are **non-modal split workspaces by default**—no blocking backdrop. While
   writing a note, charting vitals, administering medications or placing an
   order, the adjacent Chronicle or queue must remain scrollable, searchable
   and clickable.
3. **Start from existing context.** Eliminate unnecessary retyping. Support
   copy-forward from prior notes into a live side-by-side draft, sensible
   clinical defaults and one-click continuation from the item being reviewed.
4. **Role-shaped workspaces.** Doctors, nurses, pharmacy/lab teams and
   operational staff each work in distinct rhythms. Shape each surface around
   that role’s actual sequence so routine work finishes in the fewest safe
   clicks.
5. **Calm editorial clarity.** Pair warm stone surfaces, crisp paper sheets and
   River Teal accents with generous reading space in Chronicle and compact,
   scannable rows in queues. Prefer hairline dividers and progressive
   disclosure over nested cards and visual clutter.

## Choose a surface

| Task | Start here | Overlay / layout rule | Keep in view |
| --- | --- | --- | --- |
| Find or register a patient | [Patient Registry](src/features/patients/pages/PatientChronicleListPage.jsx) | Worklist page + inline/split panel | Search, filters and enough identity information to distinguish matches |
| Work an operational queue | [Shared page components](src/shared/components/page/) and [BoardUI Table](src/shared/components/boardui/Table.jsx) | Scannable table + in-place action or non-modal side panel | Row identity, relevant status and the next allowed action |
| Review a patient's care | [Patient Chronicle](src/features/patients/chronicle/PatientChroniclePageContent.jsx) | Split-ready patient workspace | Identity, allergies, visit scope and recent observations |
| Document care, chart or order | A [registered Chronicle workspace](src/features/patients/chronicle/workspaceRegistry.js) | **Non-modal split workspace** (no backdrop; chart stays interactive) | The live chart beside the draft, the confirmed write target and submit action |
| Inspect a short summary | Inline expansion or [Popover](src/components/ui/popover.jsx) | Lightweight non-blocking overlay anchored to the row | The triggering row and surrounding chart context |
| Keep a timeline reference open while working | [TimelineWindow](src/components/ui/TimelineWindow.jsx) | Movable, resizable, non-blocking window inside the chart | Notes, vital signs or a table of repeated lab results alongside a draft |
| Confirm a consequential change | [Dialog](src/components/ui/dialog.jsx) or [AlertDialog](src/components/ui/alert-dialog.jsx) | **Blocking modal** (reserved for brief confirmations & reauth only) | What will change, the affected item and a clear way back |

Keep patient clinical data in Chronicle or panels launched from it. The
[patient routes](src/features/patients/routes.js) distinguish the patient entry
point, demographic profile and clinical record. A new clinical task belongs
inside that record. Keep operational queues focused on their own work.

### Component sources

Ossal uses an explicit **hybrid component boundary** to protect bundle budgets,
accessibility and overlay stacking:

- **Data grids & interactive tables:** Use the local
  [BoardUI Table](src/shared/components/boardui/Table.jsx) (built on React Aria
  Components). Follow [boardui/README.md](src/shared/components/boardui/README.md)
  to record upstream provenance and local adaptations.
- **Overlays, menus, forms & shell controls:** Use the local Radix/shadcn
  primitives in [src/components/ui](src/components/ui/README.md) (`button`,
  `input`, `textarea`, `select`, `dialog`, `alert-dialog`, `popover`,
  `dropdown-menu`, `tabs`, `sidebar`, etc.).
- **Do not mix overlay engines.** Never mount React Aria overlays/popovers
  inside Radix dialogs or vice versa. Reuse existing keyboard, focus and portal
  handling, and keep domain/workflow logic in the owning feature.

## Role workspaces

### Navigation

Keep one [sidebar](src/components/layout/README.md) across the application.
Use the current role to prioritize daily work, then show only links allowed
by the staff member's grants and enabled services. Keep Settings in the
footer. Opening a workspace or a detail record changes the active link
without replacing the menu. Use a direct link for a single destination.

Group related work under tabs. Use the existing route for a separately
addressable page and an allowlisted URL value for a view inside a page.
Preserve the selected queue when opening a routine edit. Search, sign-in
and recovery must follow the [same access rules](src/app/routes/README.md).
On a chart, keep the sidebar in a drawer and offer permitted shortcuts in
the slim Chronicle bar. Keep the ward list available alongside the record.

| Role | Usual starting point and nearby work |
| --- | --- |
| Doctor | My Work opens the available Outpatient, Inpatient and Emergency queues. Inbox groups alerts, referrals and lab results. |
| Nurse | Start on Ward Board when permitted, otherwise Triage or My Work. Urgency view sorts ward work. Document handover in Chronicle. |
| Receptionist | Reception brings together arrivals, registration, waiting rooms and check-in. |
| Lab technician | Laboratory groups Worklist, Orders and Results. Test Catalog keeps configuration separate from specimen work. |
| Pharmacist | Dispensing separates the regular queue from discharge supply. Stock and Procurement depend on additional access. |
| Storekeeper | Stock opens the inventory overview. Keep stock requests distinct from purchasing. |
| Billing | Overview & Cash brings together the current drawer and reconciliation. Invoices, payments, claims and coverage stay separately addressable. |
| Administrator | Overview leads to Organization, Staff & Access, authorized catalog setup and audit. |

### Working in context

| Role | Primary workspace loop | Low-friction pattern |
| --- | --- | --- |
| **Doctors & clinicians** | Review prior notes, labs & meds → document → order labs/Rx | Open [ClinicalNoteWorkspace](src/features/clinical-notes/components/ClinicalNoteWorkspace.jsx) as a live split pane beside Chronicle; copy-forward directly from a prior note into the draft; open lab trends in side popovers and place orders without unmounting the draft. |
| **Nursing & ward care** | Round across ward patients → chart vitals/fluids → administer MAR | Switch patients directly from [ChronicleWardList](src/features/patients/chronicle/ChronicleWardList.jsx) without bouncing back to the Ward Board; open [AddVitalsSlideOver](src/components/chronicle/AddVitalsSlideOver.jsx), fluid balance and MAR as non-blocking split panels so allergies, active orders and timeline stay interactive beside the form. |
| **Lab & Pharmacy fulfillment** | Filter incoming queue → inspect order/patient context → verify, result or dispense | Keep queue rows scannable with the next permitted action one click away; open order inspection or verification in an inline expansion or non-modal side panel while keeping queue filters and scroll position intact. |
| **Front desk, Billing & Admin** | Search/register patient → check in, schedule, bill or configure | Start with focused search and one-click primary actions; preserve filters across refreshes and resolve routine edits in side panels or compact dialogs without losing queue context. |

### Patient data visibility by role

Only bedside and treating clinicians open **Patient Chronicle**. Doctors and
nurses share the exact same Chronicle record so ward plans, allergies, vitals,
MAR administrations and notes never diverge across shifts, while
[PatientIdentityHero](src/components/chronicle/PatientIdentityHeroSections.jsx)
prioritizes each role’s primary actions:

- **Doctors & prescribing clinicians:** Lead with **Add Note**, **Prescribe**,
  **Order Labs** and **Monitoring charts**, defaulting new notes to
  `doctor_note`.
- **Nurses & ward care:** Lead with **Record Vitals**, **MAR / Treatment Sheet**,
  **Add Note** (defaulting to `nursing_note`) and **Fluids**, with **Handover**
  and [ChronicleWardList](src/features/patients/chronicle/ChronicleWardList.jsx)
  kept within one click.

Every non-bedside role receives only the least-privilege patient context
required for its task, embedded directly inside its own queue’s side panel or
[Patient Profile](src/features/patients/pages/PatientDemographicsPage.jsx)—never
a detour into full Chronicle:

| Role | Visibility tier | Allowed patient context | Keep hidden | Presentation |
| --- | --- | --- | --- | --- |
| **Doctor / Clinician** | `FullClinical` | Full chart: identity, allergies, problems, vitals, labs, active meds, notes, orders and history | Unassigned patients unless break-glass audited | **Patient Chronicle** (doctor primary action bar) |
| **Nurse** | `FullClinical` | Same shared clinical chart across shifts | Prescribing/lab-ordering controls unless separately granted | **Patient Chronicle** (nurse primary action bar + ward strip) |
| **Pharmacist / Pharm Tech** | `Prescription` + `Demographics` | Name, MRN, Age/DOB, Sex, **Weight** (dosing), Ward/Clinic, **Allergies**, **Active Medications**, prescriptions, prescriber and discharge take-home context (plus targeted safety flags where surfaced) | Free-text doctor/nursing notes, unrelated labs, billing | **Scoped Patient & Safety Strip inside the Dispensing side panel** |
| **Lab Technician** | `Laboratory` + `Demographics` | Name, MRN, **Age/DOB & Sex** (reference ranges), Ward/Clinic (collection & critical callbacks), order/specimen notes, priority, ordering clinician and **prior results for the same test** (delta check) | Clinical notes, problem lists, prescriptions, allergies, billing | **Scoped Patient & Delta-Check header inside the Lab Queue drawer** (never link to Chronicle) |
| **Front Desk / Reception** | `Demographics` + `OperationalSummary` | Identity, contact, next of kin, insurance/NHIS ID, appointments, check-in/waiting status, ward/bed location and consent status | All clinical data (notes, diagnoses, vitals, labs, meds, allergies) | **Patient Profile** and inline Check-In / Registration drawer |
| **Accountant / Billing** | `Billing` + `Demographics` | Identity, guarantor, insurance/NHIS policy, visit/admission dates, itemized billable charges, invoices, payments, discharge clearance and claim-required billing codes | Clinical notes, vitals, raw lab results, allergies, MAR | **Scoped Billing side panel** and Billing tab on Patient Profile |
| **Administrator** | `Audit` / `OperationalSummary` | De-identified operational metrics, org/staff governance and PHI-safe audit logs (opaque IDs + break-glass reasons) | All clinical records unless holding a separate clinical role | **Admin overview & governance tables** |
| **Storekeeper** | `None` | None | All PHI | Pure stock & procurement workspace |

## Visual foundations

Use the [Ossal logo](src/components/OssalLogo.jsx) in the shell and the
[joined O](public/favicon-ossal.svg) for the app icon. Let the page heading
name the task. [Page metadata](src/shared/hooks/usePageMeta.jsx) adds the
` | Ossal` suffix to the browser title.

### Type and density

| Role | Utility and face | Weight / tracking | Application |
| --- | --- | --- | --- |
| Display | `font-display` · Timeless Serif | `400` only · `-0.025em` | Page titles and patient names. Let long names wrap. Never pair with `font-medium` or `font-semibold` (only 400 is shipped and `font-synthesis: none` is active). |
| Section heading | `font-heading` · Timeless | `500–600` · `-0.02em` | In-page section titles, modal/drawer subheads and summary headers. |
| Interface | `font-sans` · Timeless | `400–600` · normal | Clinical prose, navigation, labels, table cells and actions. |
| Data | `font-mono` · IBM Plex Mono | `400–600` · `tabular-nums` | Identifiers (MRNs, accessions), codes, timestamps and compact readings. Add `tabular-nums` whenever numeric values align in `font-sans`. |

The [self-hosted fonts](public/assets/hms-fonts-20260522.css) retain two
historical CSS variable aliases (`--font-fraunces` → Timeless Serif,
`--font-dm-sans` → Timeless). Always use the semantic utilities (`font-display`,
`font-heading`, `font-sans`, `font-mono`) or `var(--font-sans)` in new code.

- **Page headers:** [PageHeader](src/shared/components/page/PageHeader.jsx) sets
  the default title at 26 px (`30 px` from `sm`) and `size="lg"` at 30 px
  (`36 px` from `sm`). Use one `<h1>` per page and short, sentence-case section
  headings. Omit descriptions that merely repeat the title; reserve `meta` for
  high-value context like a date or shift.
- **Calm editorial rhythm:** Align page content to the header with
  `px-4 sm:px-6`. Group related controls with `gap-2`. In dense clinical
  summaries, prefer aligned rows and hairline dividers over nested cards;
  reserve a card (`--radius-card: 14px`) for a group with its own distinct
  scope or action bar.
- **Control sizing & touch targets:** Standard [inputs](src/components/ui/field-classes.js),
  [textareas](src/components/ui/textarea.jsx) and default
  [buttons](src/components/ui/button-variants.js) use `h-10` (40 px) and 10 px
  corners (`--radius`). Compact buttons use `h-8` (32 px, 8 px corners) and
  icon buttons use `size-9` (36 px). Never drop any interactive hit target
  below **24 × 24 px** (WCAG 2.2 AA floor), and keep primary and touch-screen
  controls at **40–44 px** (expand hit padding rather than shrinking targets;
  save space by removing duplicate labels and extra chrome first).
- **Radii scale:** `10 px` (`--radius`) for inputs/buttons/tables, `14 px`
  (`--radius-card`) for cards, `20 px` for dialogs, `24 px`
  (`--radius-panel-token`) for the floating sidebar and workspace sheet.
- **Responsive flow:** Start single-column and use `sm` (`40 rem`), `md`
  (`48 rem`) and `lg` (`64 rem`) for page layout. Inside Chronicle and split
  views, size internals to their container (`@container`). Give flexible
  children `min-w-0` and let actions wrap cleanly before they clip or overlap.

### Color and surfaces

[Base CSS](src/index.css) defines light and dark values,
[Theme CSS](src/theme.css) maps them to Tailwind utilities, and
[Workspace CSS](src/workspace.css) loads workspace utilities after the public
login shell. Always use semantic surface/foreground pairs so light and dark
themes stay legible together.

| Role | Utilities | Light (surface / fg) | Dark (surface / fg) |
| --- | --- | --- | --- |
| Canvas | `bg-background text-foreground` | `#f5f6f2` / `#20332d` | `#0f1715` / `#edf3f0` |
| Navigation | `bg-sidebar text-sidebar-foreground` | `#fafaf7` / `#20332d` | `#141f1c` / `#edf3f0` |
| Workspace & cards | `bg-card text-card-foreground` | `#ffffff` / `#20332d` | `#172421` / `#edf3f0` |
| Menus & popovers | `bg-popover text-popover-foreground` | `#ffffff` / `#20332d` | `#1a2925` / `#edf3f0` |
| Muted / subtle | `bg-muted text-muted-foreground` | `#f0f4ee` / `#5e6d65` | `#1e2f2b` / `#96aba1` |
| Primary action | `bg-primary text-primary-foreground` | `#196b5b` / `#ffffff` | `#44b59e` / `#0c1916` |
| Secondary action | `bg-secondary text-secondary-foreground` | `#e5f1e9` / `#20332d` | `#1e2f2b` / `#dce7e2` |
| Destructive action | `bg-destructive text-destructive-foreground` | `#9c315e` / `#ffffff` | `#ea81a6` / `#0f1715` |

River Teal marks the primary action. Use `border-border` for structural
dividers, `border-input` for interactive field boundaries, `ring-ring` for
keyboard focus and `text-muted-foreground` for supporting metadata. Keep the
floating sidebar and 24 px paper workspace sheet framing in the app shell; below
768 px the sheet meets the viewport edges and drops its shadow.

Input boundaries use `--input` (`#75887f` in light mode and `#708980` in dark
mode). Keep the field fill opaque. The [contrast tests](src/components/ui/__tests__/controlContrast.test.jsx)
check foregrounds, focus and control boundaries on the shared surfaces.

**Contrast standard:** Maintain at least **4.5:1** contrast for normal text
(and **3:1** for large display text ≥ 24 px) and at least **3:1** for
interactive control boundaries (inputs, checkboxes, focus rings and icons
conveying meaning) in both light and dark themes.

### Status and emphasis

| Meaning | Badge utility | Example |
| --- | --- | --- |
| Needs attention | `badge-chronicle-amber` | Pending review |
| Confirmed positive outcome | `badge-chronicle-emerald` | Completed |
| Critical or high-risk exception | `badge-chronicle-rose` | Critical result |
| Informational state | `badge-chronicle-sky` | In transit |

- **Semantic badge usage:** Use `<Badge>` ([badge.jsx](src/components/ui/badge.jsx),
  [badge-variants.js](src/components/ui/badge-variants.js)) for neutral UI
  metadata (`default`, `secondary`, `destructive`, `outline`), and the paired
  `badge-chronicle-*` classes for clinical/status pills. Never hardcode raw
  Tailwind palette hues (`bg-rose-50`, `text-amber-600`, etc.) in feature code.
- **Timeline category colors vs clinical urgency:** Chronicle keeps its 4-color
  entry-type coding in [timelineEntryFrameUtils.js](src/components/chronicle/timelineEntryFrameUtils.js)
  (`amber`, `emerald`, `rose`, `sky`) so clinicians can scan note, vital,
  order and procedure types at a glance. Because entry types share the same
  4 hue families as status pills, **never rely on color alone for urgency**:
  critical alerts and high-risk warnings (such as `CRITICAL` patient status,
  allergies or abnormal lab values) must carry explicit high-signal text
  labels, warning icons (`AlertTriangle`) and prominent placement near patient
  identity or the affected reading.
- Always include a readable text label with every status, keep units attached
  to every numeric reading, and reserve badges for distinctions that change a
  decision.

### Charts, icons and print

- **Charts:** Use the `--chart-1` through `--chart-5` semantic tokens. Keep
  heavy charting libraries (ECharts/zrender) lazy-loaded so initial transfer
  stays within the bundle budget. Always pair color with direct labels, units,
  reference ranges or distinct markers/patterns so series remain readable
  without color.
- **Icons:** Use Lucide icons for recognizable actions and hide decorative
  icons from assistive technology (`aria-hidden="true"`). Import individual
  icons directly (`lucide-react/dist/esm/icons/<name>.js`) rather than barrel
  imports to protect the frontend bundle budget.
- **Print:** Clinical summaries, prescriptions and tables are printed in real
  hospitals. Hide transient scroll controls, sticky chrome and open slide-over
  composers under `@media print` / `print:hidden` so printed output stays clean
  and legible.

## Pages and worklists

The app shell owns the viewport. [PageShell](src/shared/components/page/PageShell.jsx)
is transparent and full width. Let the content own its padding and avoid a
second viewport-height wrapper. Render the element returned by `usePageMeta`,
use a short title and name the primary action explicitly.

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

Pass actions only when permitted. Keep search and filters directly above the
rows they affect and preserve them during refreshes. Use a safe enum query
parameter (`useUrlEnumParam`) for persistent tabs, and keep search text and
patient details out of the URL.

### Tables

- Use the local [BoardUI Table](src/shared/components/boardui/Table.jsx) for
  interactive grids. Give every table an accessible name, an `isRowHeader`
  column and stable opaque row IDs. Preserve the direct React Aria collection
  exports, and set `selectionMode="none"` when rows only open details or
  in-place actions.
- [Default rows](src/shared/components/boardui/table.css) use 14 px type on a
  20 px line with `10 × 12 px` padding; `size="sm"` uses 13 px type on an
  18 px line with `6 × 10 px` padding. Right-align or `tabular-nums`-align
  comparable numbers and keep row actions keyboard reachable.
- The adapter wraps [TableViewport](src/components/ui/TableViewport.jsx) so
  wide tables scroll locally without triggering page-wide horizontal scroll.
  Use `stickyColumn={1}` to pin row identity, preserve scroll controls and
  verify focused row actions scroll clear of the pinned column. If narrow
  views stack rows, preserve identity, status, history and permitted actions.
- Keep search, sort and pagination on the server. Debounce server search, pass
  `AbortSignal` through every request and ignore `AbortError`. Virtualize long
  lists. Never compute global totals or global sort order from a partial page.

## Patient Chronicle

Patient Chronicle is the single home for patient clinical data. Its
[record layout](src/features/patients/chronicle/PatientChroniclePageContent.jsx)
and [responsive rules](src/features/patients/chronicle/chronicle.css) adapt
fluidly to the space left by the ward list, split composer and clinical panels.

1. **Identify the patient immediately.** Keep name, MRN/demographics, allergy
   warnings and primary permitted actions together in
   [PatientIdentityHero](src/components/chronicle/PatientIdentityHeroSections.jsx).
   “No allergies listed” describes the record—it never confirms absence of
   allergies. Show summary or emergency access controls beside identity once.
2. **Surface the current clinical picture.** Place the
   [vitals strip](src/features/patients/chronicle/ChronicleVitalsStrip.jsx)
   near identity and fit readings to the chart container width. Keep problems,
   medications, allergies and investigations scannable in the
   [summary sidebar](src/components/chronicle/ClinicalSummarySidebar.jsx). In
   [Recent Labs](src/components/chronicle/ChartSummaryLists.jsx), show the
   latest value inline and open trends/order details in an adjacent popover,
   keeping **History** available for the full authorized sequence.
3. **Make history effortless to read alongside new work.** Start on the active
   encounter. Keep visit scope, timestamp, author and entry type visible. Let
   clinicians expand prior notes, focus-read via
   [TimelineNoteReader](src/components/chronicle/TimelineNoteReader.jsx),
   filter the timeline and reach full history—**all while a split composer or
   order panel is open beside the chart**. Preserve amendments and source
   versions. New notes use `doctor_note`, `nursing_note` or
   `allied_health_note`; SOAP and ward round are templates.
4. **Support copy-forward without blind duplication.** Clicking **Copy note**
   on a prior note ([CopyNoteModal](src/components/chronicle/CopyNoteModal.jsx)
   / [TimelineNoteReader](src/components/chronicle/TimelineNoteReader.jsx))
   should pre-populate a new draft directly in the side-by-side composer so the
   clinician can compare against the original note in the live Chronicle and
   edit before signing. Copy-forward must always target the confirmed current
   write encounter, never silently overwrite the source note, and make it easy
   to review what changed before submission.
5. **Keep the write destination explicit.** Reading a historical visit must
   never retarget a new note, copy-forward draft or order. Always resolve
   writes through [chronicleWriteTarget](src/features/patients/chronicle/chronicleWriteTarget.js)
   and block submission if the active encounter is closed or ambiguous. An
   amendment always addresses its original note ID and expected version.

| Available space | Reading | Writing or charting in a split workspace |
| --- | --- | --- |
| `lg` and above | Summary beside timeline when space allows; ward strip stays accessible | Keep live chart and split workspace side by side. Collapse secondary chrome first so both reading and writing stay comfortable. |
| `md` to below `lg` | Switch between **Chronicle** and **Summary** | Fit the split chart + draft/panel to the remaining width without blocking interaction with the chart. |
| Below `md` | Keep identity and warnings above the view switch | Use **View chart**, then **Return to draft** for a note or **Return to panel** for other tasks. Keep both panes mounted. |

Keep the note composer mounted when opening an adjacent order
([LabOrderForm](src/components/laboratory/LabOrderForm.jsx) /
[AddPrescriptionSlideOver](src/components/chronicle/AddPrescriptionSlideOver.jsx)).
Each form owns its own submission and failure recovery; saving a note never
dispatches an order. The [authenticated note draft](src/features/patients/chronicle/README.md)
lives in memory only, is lost on hard reload, and must reconfirm patient access
before restoration.

## Forms and overlays

### Three-tier overlay model

Choose the least disruptive overlay that fits the task:

1. **Non-modal split workspace (default for clinical & queue actions):** No
   backdrop, no body scroll lock. The parent Chronicle or worklist remains
   interactive beside the panel (see
   [ClinicalNoteWorkspace](src/features/clinical-notes/components/ClinicalNoteWorkspace.jsx),
   [AddVitalsSlideOver](src/components/chronicle/AddVitalsSlideOver.jsx),
   [AddPrescriptionSlideOver](src/components/chronicle/AddPrescriptionSlideOver.jsx)).
   Register clinical panels in [workspaceRegistry.js](src/features/patients/chronicle/workspaceRegistry.js)
   and coordinate them through [useChronicleWorkspaceRouting](src/features/patients/chronicle/useChronicleWorkspaceRouting.js)
   and [useMultipleSlideOvers](src/hooks/useSlideOver.js), preserving navigation
   state and returning focus to the opener on close.
2. **References and quick lookups** use inline expansion or Popover for short
   information anchored to a row. Use [TimelineWindow](src/components/ui/TimelineWindow.jsx)
   for longer references that clinicians can move, resize or minimize while
   editing. Follow the [timeline example](src/components/chronicle/README.md#floating-timeline-references)
   for independent per-entry windows and clinical content. Opening another
   reference must preserve every existing window's position, size and state.
3. **Blocking modal (`Dialog` / `AlertDialog`):** Reserved strictly for brief,
   high-consequence confirmations (discharge, deletion, safety override,
   fresh reauthentication) where background interaction would be unsafe. A
   modal must trap focus and close cleanly on Escape.

Use [SlideOver](src/components/ui/SlideOver.jsx) for every new right-hand work
panel across HMS. Supply `open`, an accessible `title` and a guarded `onClose`.
Use `size="wide"` for complex forms, `header` for a custom heading or
`customLayout` when a workflow owns the header, scroll area and footer. A
workflow that handles Escape itself can pass a `panelRef` and omit `onClose`
on the surface. Keep its close button and busy guards inside the workflow.

The [shared surface](src/components/ui/SlideOverSurface.jsx) owns placement,
layering and left-edge resizing for SlideOver, existing Radix split dialogs, right sheets and the
inline note editor. Use one divider per split. The left-hand order form beside
a draft uses `resizable={false}` because the draft already controls the split.
Drag the divider or use arrow keys to resize. Double-click or press Enter to
restore the default width and clear the saved preference for that panel.
The browser remembers each workspace's width across charts for the signed-in
clinician at the current facility. Unowned browser-wide widths are ignored.
Use a static `widthKey` on standalone panels outside the workspace host.
Keep modal confirmations and blocking sheets modal.
Do not duplicate fixed positioning, backdrops or layer values in features.
The
[split layout](src/features/patients/chronicle/split-workspace.css) gives them
a column below navigation, keeps the reader interactive and provides
**View chart** on narrow screens.

Keep the [opening visit](src/features/patients/chronicle/useChronicleWorkspaceVisit.js)
separate from the visit the clinician is reading. Recheck the link against
current access and fresh encounter data. Close the active form before using
the ward list to change patients. Preserve server confirmation and recovery
rules when the adjacent worklist refreshes.

### Form ergonomics & validation

- Give every field a visible label, units where clinically relevant and
  associated inline error text (`aria-invalid` + `aria-describedby`). Mark
  required or optional fields consistently and place a clear error summary near
  submit when a long form fails validation.
- Use `default` for the primary action, `outline` or `ghost` for Cancel/Close,
  and `destructive` for irreversible actions with explicit consequence copy
  (e.g. “Cancel order”, not “OK”). Give every icon-only button an accessible
  name and keep essential actions visible on touch and keyboard focus.
- Let long form bodies scroll inside the panel while keeping the header
  (including patient/item identity) and footer actions pinned and reachable
  above on-screen keyboards, bottom safe areas and incoming toasts.
- Use [WorkflowSteps](src/components/ui/workflow-steps.jsx) for multi-step
  panels (`currentStep` and `onStepClick` are one-based). Route clicks and
  keyboard shortcuts through the same validation, scope `useWorkflowKeyboard`
  with `scopeRef`, and keep `Tab` for normal focus traversal with visible Back
  and Next controls. **Workflow shortcuts must never hijack standard text
  editing (`PageUp`/`PageDown`, `Cmd/Ctrl + Arrow`) while focus is inside an
  input or textarea, and should avoid overriding browser tab switching
  (`Cmd/Ctrl + 1–9`).**

### Stacking order

[UI_Z_INDEX](src/components/ui/zIndex.js) defines the canonical overlay scale:
`BASE` (`10`) → `STICKY` (`40`) → `SLIDE_OVER` (`100`) → `POPOVER_OVERLAY`
(`200`) → `MODAL` (`300`) → `TOAST` (`400`). Shared selects, dropdowns and
popovers already default to `POPOVER_OVERLAY` so menus opened inside a
slide-over never render behind it. Always verify both backdrop and content
portals when opening a confirmation above a panel, and confirm `Escape` closes
only the topmost layer. A portaled menu inside a modal inherits that modal’s
layer so it remains visible below any later confirmation. Tab can cross
between non-modal panels and the chart.

## Feedback

| Situation | What the user should see |
| --- | --- |
| First load | A stable shell and one loading announcement. Defer heavy charts and secondary panels. |
| Refresh | Keep authorized content in place and label it “Updating…” until current. Prevent actions on obsolete rows. |
| Empty | Distinguish “No orders yet” from “No orders match these filters”. Offer **Clear filters** when filtered. |
| Read failed | Name the affected section and offer **Retry**. Keep unaffected work usable. |
| Access pending or denied | Hide protected content until authorized (fail closed). Show a distinct access state and offer emergency access only when eligible. |
| Saving | Show progress at the submit control, prevent duplicate submission and keep the draft intact. |
| Outcome unknown | Say “Save unconfirmed”. Follow the workflow’s recovery path before offering another submission. |
| Confirmed | Update the affected row or timeline entry immediately. Keep persistent clinical warnings in context even after a toast disappears. |

Use [PageState](src/shared/components/page/PageState.jsx) for `loading`,
`empty` and `error` (`fullHeight={false}` inside sections; a function `action`
renders Retry, an element renders a custom action).

Use [clinicalPermissions.js](src/features/patients/chronicle/clinicalPermissions.js)
for full clinical detail and each write action separately. Summary access
exposes only authorized summaries and keeps restricted sections unmounted.
Follow the [realtime policy](../docs/performance/realtime-delta-optimistic-ui-policy.md)
for delta updates and recovery. Keep PHI out of browser titles, breadcrumbs,
URLs, logs, telemetry, cache keys, persistent browser storage and test
evidence.

**Purposeful motion:** Use brief, functional feedback (such as highlighting a
newly recorded vital or subtle panel transition) so clinicians notice what
changed without waiting on animation. Respect `prefers-reduced-motion` and
never delay clinical work with staggered entrance animations.

## Review

Verify real tasks from entry to completion with synthetic data:

- **Context continuity:** Open a clinical or queue panel and confirm you can
  still scroll, search, expand prior notes and interact with the adjacent
  Chronicle/queue (except on intentional blocking confirmations). Test
  copy-forward into a side-by-side draft and verify the target encounter.
- **Responsive & overflow resilience:** Test phone, tablet and laptop widths
  with long patient names, large values, 200% zoom and the narrowest split
  view. Check for clipped units, hidden allergy warnings, covered footers and
  page-wide horizontal scroll.
- **Contrast & touch ergonomics:** Verify light and dark themes against WCAG AA
  (≥ 4.5:1 text, ≥ 3:1 control/input borders and focus rings) and confirm every
  interactive control meets the ≥ 24 px minimum (40–44 px for primary/touch
  actions). Verify `prefers-reduced-motion` keeps every state change clear.
- **Keyboard & layering:** Navigate BoardUI tables with arrow keys, reach row
  actions, type inside inputs using `Cmd/Ctrl + Arrow` without triggering step
  jumps, open a popover inside a panel, dismiss layers with `Escape` one at a
  time and confirm focus returns cleanly.
- **Failure, access & slow-network resilience:** Exercise empty, slow, failed,
  denied and reconnect states; switch patients and confirm no prior record or
  draft leaks without renewed access. Check [frontend validation](README.md) and
  [performance budgets](../docs/performance/performance-budget.md).
- **No dead UI left behind:** When removing or replacing a feature, layout or
  style, delete the obsolete components, CSS rules, tokens, routes and tests
  instead of leaving unused fallbacks behind—rely on Git history if anything
  needs to be recovered later.
