# Chronicle Design System

A magazine-style, narrative-focused design system for healthcare interfaces.

## Philosophy

**"Patient data as story, not spreadsheet."**

Chronicle transforms clinical data from database rows into meaningful narratives. Every patient has a story; the UI honors that through editorial typography, warm colors, and timeline-centric layouts.

---

## Typography

| Role | Font | Usage |
|------|------|-------|
| Display | `Timeless Serif` | Patient names, editorial page titles |
| Interface | `Timeless` | Navigation, controls, body copy, section headers, labels |
| Data | `IBM Plex Mono` | MRNs, vitals, timestamps, clinical codes |

```css
.font-display { font-family: var(--font-fraunces); }
.font-heading { font-family: var(--font-dm-sans); }
.font-mono { font-family: var(--font-ibm-plex-mono); }
```

Fonts are served locally from `public/assets/`. The legacy `--font-fraunces`
token remains the display alias for `Timeless Serif`; `--font-dm-sans` and
Tailwind `font-sans` use `Timeless` (`TimelessSans-Grotesk` Regular/Medium/Semibold/Bold). Keep display serif
type out of operational controls and dense clinical text.

---

## Color Palette

### Base

#### Light (River Teal & Warm Stone)
- Page Canvas (`--background`): `#f5f6f2` - warm stone canvas around the floating sidebar & workspace sheet
- Floating Sidebar (`--sidebar`): `#fafaf7` - elevated warm rail (`rounded-[24px]`)
- Workspace Sheet & Cards (`--card`): `#ffffff` - crisp white paper surface
- Foreground (`--foreground`): `#20332d` - deep forest-slate ink
- Primary Action (`--primary`): `#196b5b` (hover `#15594d`) - River Teal
- Secondary / Selected Tint (`--secondary`): `#e5f1e9` - soft sage
- Border (`--border`): `#dfe5df` - subtle sage-stone hairline dividers

#### Dark (Deep River Slate)
- Background: `#0f1715` - deep river slate
- Foreground: `#edf3f0` - warm off-white
- Card: `#172421` - elevated slate surface
- Primary Action: `#44b59e` - luminous river teal
- Border: `#263833` - subtle dividers

### Accents
| Color | OKLCH | Usage |
|-------|-------|-------|
| Amber | `oklch(0.75 0.18 55)` | Primary actions, attention, timeline nodes |
| Emerald | `oklch(0.70 0.17 155)` | Positive/stable status |
| Rose | `oklch(0.65 0.22 15)` | Critical alerts, allergies |
| Sky | `oklch(0.70 0.15 230)` | Informational, medications |

Light-mode primary actions and links use deep bronze `oklch(0.49 0.10 57)`
with near-white button text. Amber remains the attention and timeline accent;
it is not the foreground for small text on white. Chronicle badge utilities use
separate readable foreground tokens in light and dark themes, so clinical
meaning remains recognizable without relying on a low-contrast accent color.

---

## Components

### PageShell
Base page container for Chronicle layouts.
- Applies `w-full min-w-0 bg-background`; content owns its padding.
- The app shell owns viewport height. Do not add a second viewport-height
  minimum to ordinary pages below its fixed 64px toolbar.
- Use as the outer wrapper for page content.

```jsx
import { PageShell } from '@/shared/components/page/PageShell';

<PageShell>
  {/* page content */}
</PageShell>
```

### PageHeader
Chronicle-aligned page header with title, description, metadata, and actions.

```jsx
import { PageHeader } from '@/shared/components/page/PageHeader';

<PageHeader
  title="Scheduling"
  description="Appointments and templates"
  meta="Updated 2 minutes ago"
  actions={<Button size="sm">New</Button>}
/>
```

### PageState
Standardized loading, error, and empty states.

```jsx
import { PageState } from '@/shared/components/page/PageState';

<PageState
  variant="error"
  title="Failed to load"
  description="Try again in a moment."
  action={() => refetch()}
/>
```

### PatientChronicleCard
Magazine-style patient list card with:
- Status ribbon (critical/warning/stable)
- Display typography for names
- Clinical synopsis grid
- Vitals sparkline
- Hover-reveal actions

```jsx
import { PatientChronicleCard } from '@/components/chronicle';

<PatientChronicleCard
  patient={patient}
  index={0}
  onStartRound={handleStartRound}
/>
```

### TimelineEntry
Chronological clinical event with:
- Color-coded nodes by entry type
- Expandable content
- Author attribution
- Type-specific content renderers

```jsx
import { TimelineEntry, TimelineGroup } from '@/components/chronicle';

<TimelineGroup date="Today" entries={entries} />
```

Entry types: `doctor_note`, `nursing_note`, `allied_health_note`, `vitals`, `medication`, `prescription`, `lab_result`, `order`, `consult`, `admission`, `discharge`, `procedure`, `referral`. Legacy note aliases such as `progress_note`, `soap_note`, and `consult_note` may appear in old fixtures or cached entries, but new clinical notes use the three workstream note types; SOAP, HPI, ward round, and similar labels belong to templates.

### ClinicalSummarySidebar
Desktop-visible patient context (hidden on mobile and when a slide-over is open):
- Active problems with severity
- Current medications
- High-visibility allergies
- Recent lab results with abnormal highlighting

```jsx
import { ClinicalSummarySidebar } from '@/components/chronicle';

<ClinicalSummarySidebar
  patient={patient}
  problems={problems}
  medications={medications}
  allergies={allergies}
  labResults={labResults}
/>
```

### PatientIdentityHero
Editorial patient header with:
- Large display name
- Demographics line
- Prominent allergy warnings
- Quick action buttons

```jsx
import { PatientIdentityHero } from '@/components/chronicle';

<PatientIdentityHero
  patient={patient}
  onAddNote={handleAddNote}
  onRecordVitals={handleRecordVitals}
  onPrescribe={handlePrescribe}
/>
```

---

## Performance & Responsiveness

- Chronicle must stay responsive on modest client hardware; the default UI should not assume high-end devices.
- Favor light DOM and predictable render cost: virtualize long lists and defer heavy charts/calendars.
- Keep motion minimal and honor `prefers-reduced-motion`.

---

## Animations

### Entry Animation
```css
.animate-chronicle-enter {
  animation: chronicle-enter 0.5s ease-out both;
}
```
Use with stagger classes: `.stagger-1` through `.stagger-10` (50ms increments)

### Node Pulse
```css
.animate-node-pulse {
  animation: node-pulse 2s ease-in-out infinite;
}
```
For recent/active timeline nodes.

### Vital Update Flash
```css
.animate-vital-update {
  animation: vital-update 1s ease-out;
}
```
Flash highlight when vitals update.

---

## CSS Utilities

### Status Ribbons
```css
.status-ribbon-critical  /* Rose gradient */
.status-ribbon-warning   /* Amber gradient */
.status-ribbon-stable    /* Emerald gradient */
```

### Timeline
```css
.timeline-spine          /* Gradient vertical line */
.timeline-node           /* Base node styling */
.timeline-node-amber     /* Amber node with glow */
.timeline-node-emerald   /* Emerald node with glow */
.timeline-node-rose      /* Rose node with glow */
.timeline-node-sky       /* Sky node with glow */
```

### Badges
```css
.badge-chronicle-amber
.badge-chronicle-emerald
.badge-chronicle-rose
.badge-chronicle-sky
```

### Dividers
```css
.divider-gradient  /* Fade-out horizontal divider */
```

---

## Page Layouts

### Patient List (PatientChronicleListPage)
- Editorial header with title + description
- Search + view toggle
- All Patients / My Patients tabs (clinical roles)
- Recent + context sections
- Grid (default) or list view
- Staggered card animations

### Patient Detail (PatientChroniclePage)
- PatientIdentityHero header
- Two-column layout:
  - Left: ClinicalSummarySidebar (sticky)
  - Right: Filterable timeline chronicle

---

## Usage Guidelines

### Do
- Use `font-display` for patient names
- Use `font-mono` for all clinical data (MRNs, vitals, timestamps)
- Use `PageShell`, `PageHeader`, and `PageState` for consistent Chronicle page framing
- Show allergies prominently with rose accent
- Use timeline as primary navigation metaphor
- Stagger animations on list renders
- Keep actions visible on hover

### Don't
- Use generic system fonts
- Hide critical information in tabs
- Use flat lists for clinical events
- Overload with simultaneous animations
- Mix design systems on same page

---

## File Structure

```
frontend/src/components/chronicle/
├── index.js                    # Exports (authoritative list)
├── PatientChronicleCard.jsx    # List card component
├── TimelineEntry.jsx           # Timeline components
├── ClinicalSummarySidebar.jsx  # Context sidebar
└── PatientIdentityHero.jsx     # Patient header

frontend/src/pages/patients/
├── PatientChronicleListPage.jsx  # /patients
└── PatientChroniclePage.jsx      # /patients/:id
```

---

## Mobile Responsiveness

Chronicle is designed mobile-first. All components should adapt gracefully to smaller screens.

### Breakpoints

Use Tailwind's responsive prefixes:
- Default (no prefix): Mobile (< 640px)
- `sm:`: Small screens (≥ 640px)
- `md:`: Medium screens (≥ 768px)
- `lg:`: Large screens (≥ 1024px)

### Responsive Patterns

#### Typography Scaling
```jsx
// Page titles - smaller on mobile
<h1 className="font-display text-2xl sm:text-3xl lg:text-4xl">

// Card headers - readable on small screens
<h3 className="font-display text-lg sm:text-2xl truncate">

// Data labels - compact on mobile
<span className="font-mono text-[9px] sm:text-[10px] uppercase">

// Body text
<span className="text-xs sm:text-sm">
```

#### Spacing & Padding
```jsx
// Page containers
<div className="p-4 sm:p-6">

// Card components
<article className="p-4 sm:p-6 rounded-xl sm:rounded-2xl">

// Section margins
<div className="mb-3 sm:mb-4">
<div className="gap-2 sm:gap-6">
```

#### Touch-Friendly Actions
```jsx
// Buttons always visible on mobile, hover on desktop
<div className="flex gap-2 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
  <Button className="flex-1 sm:flex-none h-8">Action</Button>
</div>

// Full-width buttons on mobile
<Button className="w-full sm:w-auto">Register</Button>
```

#### Grid to Stack Layout
```jsx
// Vitals: grid on mobile, flex on desktop
<div className="grid grid-cols-4 gap-2 sm:flex sm:items-center sm:gap-4">

// Info grid: compact on mobile
<div className="grid grid-cols-3 gap-2 sm:gap-6">

// Card grid: responsive columns
<div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-6">
```

#### Badges & Status Indicators
```jsx
// Stack vertically on mobile
<div className="flex flex-col sm:flex-row items-end sm:items-center gap-1 sm:gap-2">
  <span className="badge-chronicle-rose text-[10px] sm:text-xs px-1.5 sm:px-2 py-0.5">
    <span className="hidden sm:inline">CRITICAL</span>
    <span className="sm:hidden">CRIT</span>
  </span>
</div>
```

#### Text Truncation
```jsx
// Prevent overflow on small screens
<div className="min-w-0 flex-1">
  <h3 className="truncate">Long patient name here</h3>
</div>
```

#### Filters & Controls
```jsx
// Stack filters on mobile
<div className="flex flex-col gap-3">
  <Input className="w-full" />
  <div className="flex flex-wrap items-center gap-2">
    <Select className="w-full sm:w-[160px]">
    <div className="ml-auto">...</div>
  </div>
</div>
```

### Mobile Guidelines

#### Do
- Use `text-[10px] sm:text-xs` for compact data
- Make all buttons/actions visible on mobile (no hover-only)
- Use `flex-1` for full-width mobile buttons
- Add `truncate` and `min-w-0` for text overflow
- Stack elements with `flex-col sm:flex-row`
- Use smaller padding: `p-4 sm:p-6`
- Show abbreviated text on mobile: `<span className="sm:hidden">ALLERGY</span>`

#### Don't
- Use fixed large font sizes without responsive variants
- Rely on hover states for critical actions
- Use wide fixed-width elements on mobile
- Forget `min-w-0` when using truncate in flex containers
- Use horizontal layouts that overflow on small screens

---

## Slide-Over Panels

Chronicle uses slide-over panels for forms (prescriptions, notes, vitals, lab orders, referrals). These panels slide in from the right without blocking the main content.

### Z-Index Hierarchy

**CRITICAL: Follow this z-index hierarchy to prevent dropdown/popover issues.**

| Layer | Z-Index | Usage |
|-------|---------|-------|
| Base content | `z-0` to `z-10` | Normal page content |
| Sticky headers | `z-20` to `z-40` | Sticky sidebars, headers |
| Slide-over panels | `z-[100]` | Form slide-overs |
| Dropdowns/Popovers inside slide-overs | `z-[200]` | SelectContent, DropdownMenuContent, PopoverContent |
| Modals/Dialogs | `z-[300]` | Confirmation dialogs, alerts |
| Toasts | `z-[400]` | Toast notifications |

### Slide-Over Container Pattern

```jsx
<div
  className={cn(
    "fixed inset-y-0 right-0 z-[100] w-full lg:w-1/2 bg-background border-l border-border",
    "transform transition-transform duration-300 ease-in-out",
    "flex flex-col shadow-2xl",
    open ? "translate-x-0" : "translate-x-full"
  )}
>
  {/* Header */}
  <header className="flex items-center justify-between px-6 py-4 border-b border-border bg-card">
    {/* Icon + Title */}
    {/* Close button */}
  </header>

  {/* Content - scrollable */}
  <div className="flex-1 overflow-y-auto px-6 py-6">
    {/* Form content */}
  </div>

  {/* Footer - fixed */}
  <footer className="border-t border-border bg-card px-6 py-4 flex items-center justify-between">
    {/* Cancel + Submit buttons */}
  </footer>
</div>
```

### Dropdown Z-Index Fix

**ALWAYS add `z-[200]` to dropdown content inside slide-overs:**

```jsx
// ❌ WRONG - dropdown will be hidden behind slide-over
<Select>
  <SelectTrigger>...</SelectTrigger>
  <SelectContent>  {/* Missing z-index! */}
    ...
  </SelectContent>
</Select>

// ✅ CORRECT - dropdown appears above slide-over
<Select>
  <SelectTrigger>...</SelectTrigger>
  <SelectContent className="z-[200]">
    ...
  </SelectContent>
</Select>
```

This applies to ALL popover-based components inside slide-overs:
- `SelectContent` → `className="z-[200]"`
- `DropdownMenuContent` → `className="z-[200]"`
- `PopoverContent` → `className="z-[200]"`
- `Combobox` popover (`PopoverContent`) → ensure `className="z-[200]"`
- `DatePicker` popover (`PopoverContent`) → `className="z-[200]"`

### Slide-Over Styling

| Element | Classes |
|---------|---------|
| Header icon background | `bg-{color}-100 dark:bg-{color}-900/30` |
| Header icon | `text-{color}-600 dark:text-{color}-400` |
| Title | `font-display text-xl text-foreground` |
| Subtitle | `font-mono text-xs text-muted-foreground` |
| Close button | `variant="destructive" size="sm"` with `font-mono text-xs` |
| Footer buttons | `font-mono text-xs` |
| Submit button | `bg-{accent}-600 hover:bg-{accent}-700` |

### Accent Colors by Form Type

| Form | Accent Color | Icon |
|------|--------------|------|
| Clinical Notes | Amber | `FileText` |
| Vitals | Rose | `Activity` |
| Prescriptions | Amber | `Pill` |
| Lab Orders | Sky | `TestTube2` |
| Referrals/Consults | Emerald | `Send` |

### WorkflowSteps

**IMPORTANT: Always use clickable step indicators for multi-step workflows.**

Reusable step indicator with click navigation and keyboard shortcuts. Use for all wizard-style flows.

```jsx
import { WorkflowSteps, WorkflowKeyboardHints, useWorkflowKeyboard } from '@/components/ui/workflow-steps';

// Clickable step indicators
<WorkflowSteps
  steps={steps}              // Array of { id, title }
  currentStep={currentStep}   // 1-indexed current step
  onStepClick={goToStep}      // (stepNumber) => void
/>

// Keyboard hints bar (optional)
<WorkflowKeyboardHints totalSteps={4} />

// Keyboard navigation hook
useWorkflowKeyboard({
  enabled: open,
  currentStep,
  totalSteps,
  onNextStep,
  onPrevStep,
  onGoToStep,
  onComplete,
  onClose,
});
```

Keyboard shortcuts: `Tab` (next field), `PgDn`/`⌘→` (next step), `PgUp`/`⌘←` (prev step), `⌘1-9` (jump to step), `Esc` (close).

---

### useSlideOver Hook

**IMPORTANT: Always use this hook for slide-overs to auto-collapse the sidebar.**

The `useSlideOver` and `useMultipleSlideOvers` hooks manage slide-over state and automatically collapse the sidebar when a slide-over opens, then restore it when closed.

#### Single Slide-Over

```jsx
import { useSlideOver } from '@/hooks/useSlideOver';

function MyComponent() {
  const [isOpen, open, close] = useSlideOver();

  return (
    <>
      <Button onClick={open}>Open Panel</Button>
      <MySlideOver open={isOpen} onClose={close} />
    </>
  );
}
```

#### Multiple Slide-Overs (Recommended)

When a page has multiple slide-overs, use `useMultipleSlideOvers` to ensure only one is open at a time:

```jsx
import { useMultipleSlideOvers } from '@/hooks/useSlideOver';

function PatientPage() {
  // Define all slide-over names
  const slideOvers = useMultipleSlideOvers(['note', 'vitals', 'prescription', 'labs', 'referral']);

  // Open handlers
  const handleAddNote = () => slideOvers.open('note');
  const handleRecordVitals = () => slideOvers.open('vitals');

  // Close handler (restores sidebar)
  const handleClose = () => slideOvers.close();

  return (
    <>
      <Button onClick={handleAddNote}>Add Note</Button>
      <Button onClick={handleRecordVitals}>Record Vitals</Button>

      <NoteSlideOver
        open={slideOvers.isOpen('note')}
        onClose={handleClose}
      />
      <VitalsSlideOver
        open={slideOvers.isOpen('vitals')}
        onClose={handleClose}
      />
    </>
  );
}
```

#### How It Works

1. **On Open**: Stores current sidebar state, then collapses sidebar
2. **On Close**: Restores sidebar to its previous state (expanded or collapsed)
3. **Single Active**: Only one slide-over can be open at a time with `useMultipleSlideOvers`

---

## Extending Chronicle

When building new pages:

1. **Import chronicle components**
   ```jsx
   import { PatientIdentityHero, ClinicalSummarySidebar } from '@/components/chronicle';
   ```

2. **Use chronicle typography**
   ```jsx
   <h1 className="font-display text-4xl">Page Title</h1>
   <span className="font-mono text-xs">MRN-2024-00847</span>
   ```

3. **Apply chronicle colors**
   ```jsx
   <div className="bg-card border-border">
   <span className="text-primary">Amber accent</span>
   <span className="badge-chronicle-rose">Critical</span>
   ```

4. **Use chronicle animations**
   ```jsx
   <div className="animate-chronicle-enter stagger-1">
   ```
