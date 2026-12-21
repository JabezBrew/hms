import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import ClipboardList from 'lucide-react/dist/esm/icons/clipboard-list.js';
import Activity from 'lucide-react/dist/esm/icons/activity.js';
import Phone from 'lucide-react/dist/esm/icons/phone.js';
import UserPlus from 'lucide-react/dist/esm/icons/user-plus.js';
import LogOut from 'lucide-react/dist/esm/icons/log-out.js';
import Heart from 'lucide-react/dist/esm/icons/heart.js';
import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js';
import Folder from 'lucide-react/dist/esm/icons/folder.js';
import Lock from 'lucide-react/dist/esm/icons/lock.js';
import Users from 'lucide-react/dist/esm/icons/users.js';
import Building2 from 'lucide-react/dist/esm/icons/building-2.js';
import Globe from 'lucide-react/dist/esm/icons/globe.js';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { useMemo } from "react";
import { cn } from "@/lib/utils";

import { useAvailableNoteTemplates } from "@/features/clinical-notes/hooks";
import {
  CLINICAL_NOTE_TYPES,
  clinicalNoteTypeLabel,
  normalizeClinicalNoteType,
} from "@/features/clinical-notes/noteTypes";

// Icon mapping for template icons (Lucide icon names to components)
const ICON_MAP = {
  'file-text': FileText,
  'clipboard-list': ClipboardList,
  'activity': Activity,
  'phone': Phone,
  'user-plus': UserPlus,
  'log-out': LogOut,
  'heart-pulse': Heart,
  'heart': Heart,
  'stethoscope': Stethoscope,
  'folder': Folder,
};

// Color mapping for clinical note workstreams
const CATEGORY_ICONS = {
  [CLINICAL_NOTE_TYPES.DOCTOR]: 'bg-[var(--chronicle-amber-bg)] text-[var(--chronicle-amber-foreground)]',
  [CLINICAL_NOTE_TYPES.NURSING]: 'bg-[var(--chronicle-sky-bg)] text-[var(--chronicle-sky-foreground)]',
  [CLINICAL_NOTE_TYPES.ALLIED_HEALTH]: 'bg-[var(--chronicle-emerald-bg)] text-[var(--chronicle-emerald-foreground)]',
};

// Clinical note workstream display names
const CATEGORY_LABELS = {
  [CLINICAL_NOTE_TYPES.DOCTOR]: clinicalNoteTypeLabel(CLINICAL_NOTE_TYPES.DOCTOR),
  [CLINICAL_NOTE_TYPES.NURSING]: clinicalNoteTypeLabel(CLINICAL_NOTE_TYPES.NURSING),
  [CLINICAL_NOTE_TYPES.ALLIED_HEALTH]: clinicalNoteTypeLabel(CLINICAL_NOTE_TYPES.ALLIED_HEALTH),
};

// Visibility icons
const VISIBILITY_ICONS = {
  private: Lock,
  role: Users,
  department: Building2,
  public: Globe,
};

const CATEGORY_ORDER = [
  CLINICAL_NOTE_TYPES.DOCTOR,
  CLINICAL_NOTE_TYPES.NURSING,
  CLINICAL_NOTE_TYPES.ALLIED_HEALTH,
];

// Derive steps from template structure
const getStepsFromTemplate = (template) => {
  if (!template.structure) return [];

  // Handle both array and object structure formats
  const sections = Array.isArray(template.structure)
    ? template.structure
    : template.structure.sections || [];

  return sections.map((section, index) => ({
    id: section.name?.toLowerCase().replace(/\s+/g, '_') || `step_${index}`,
    title: section.name || section.section || `Step ${index + 1}`,
  }));
};

/**
 * NoteTypeSelector - Grid of note templates for selection
 *
 * Features:
 * - Fetches available templates from API
 * - Groups templates by category
 * - Shows visibility indicators
 * - Chronicle-styled cards with icons
 *
 * @param {function} onSelect - Callback when a template is selected
 * @param {array} templates - Optional pre-loaded templates (overrides API fetch)
 * @param {boolean} isLoading - Optional loading state for pre-loaded templates
 * @param {boolean} enabled - Enable/disable the API fetch (for lazy loading)
 */
const NoteTypeSelector = ({ onSelect, templates: propTemplates, isLoading: propIsLoading, enabled = true }) => {
  // Use provided templates or fetch from API (with lazy loading support)
  const { data: apiTemplates, isLoading: apiIsLoading } = useAvailableNoteTemplates({ enabled: enabled && !propTemplates });

  const templates = useMemo(
    () => (propTemplates || apiTemplates || []),
    [apiTemplates, propTemplates]
  );
  const isLoading = propIsLoading || apiIsLoading;

  // Group templates by clinical note workstream. Specific shapes like SOAP/HPI stay in the template title/structure.
  const groupedTemplates = useMemo(() => {
    if (!templates?.length) return {};

    return templates.reduce((acc, template) => {
      const category = normalizeClinicalNoteType(template.note_type || template.category);
      if (!acc[category]) acc[category] = [];
      acc[category].push(template);
      return acc;
    }, {});
  }, [templates]);

  // Get sorted category keys (system categories first, then custom)
  const sortedCategories = useMemo(() => Object.keys(groupedTemplates).sort((a, b) => {
    const indexA = CATEGORY_ORDER.indexOf(a);
    const indexB = CATEGORY_ORDER.indexOf(b);
    if (indexA === -1 && indexB === -1) return 0;
    if (indexA === -1) return 1;
    if (indexB === -1) return -1;
    return indexA - indexB;
  }), [groupedTemplates]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <LoadingSpinner className="size-8 text-muted-foreground" />
        <span className="ml-3 text-sm text-muted-foreground">Loading templates…</span>
      </div>
    );
  }

  if (!templates?.length) {
    return (
      <div className="text-center py-12">
        <FileText className="size-12 mx-auto text-muted-foreground mb-4" />
        <h3 className="font-display text-lg text-foreground mb-2">No Templates Available</h3>
        <p className="text-sm text-muted-foreground">
          No note templates are available. Please contact your administrator.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div>
        <h3 className="font-display text-2xl text-foreground mb-2">
          Select Note Template
        </h3>
        <p className="text-sm text-muted-foreground">
          Choose the template that matches the clinical note you want to write
        </p>
      </div>

      {/* Render templates grouped by category */}
      {sortedCategories.map((category) => {
        const categoryTemplates = groupedTemplates[category];
        if (!categoryTemplates?.length) return null;

        const iconStyle = CATEGORY_ICONS[category] || 'bg-muted text-muted-foreground';

        return (
          <div key={category} className="space-y-3">
            {/* Category Header */}
            <h4 className="text-xs font-medium text-muted-foreground border-b border-border pb-2">
              {CATEGORY_LABELS[category] || category}
            </h4>

            {/* Template Cards */}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-3">
              {categoryTemplates.map((template) => {
                const Icon = ICON_MAP[template.icon] || FileText;
                const VisibilityIcon = VISIBILITY_ICONS[template.visibility] || Globe;
                const steps = getStepsFromTemplate(template);
                const isSystemTemplate = !template.created_by;
                const templateMode = template.latest_published_revision_mode || 'structured';
                const templateVersion = template.latest_published_revision_version;
                const modeLabel = templateMode === 'written'
                  ? 'Written'
                  : templateMode === 'hybrid'
                  ? 'Hybrid'
                  : 'Structured';

                return (
                  <button
                    type="button"
                    key={template.id}
                    onClick={() => onSelect(template)}
                    className="flex min-w-0 flex-col items-start rounded-lg border border-border bg-card p-3 text-left transition-colors hover:border-input hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <div className="mb-2 flex w-full items-center justify-between">
                      <div className={cn("flex size-8 items-center justify-center rounded-lg", iconStyle)}>
                        <Icon className="size-5" aria-hidden="true" />
                      </div>

                      {/* Visibility indicator */}
                      <div className="flex items-center gap-1.5">
                        {isSystemTemplate && (
                          <span className="px-1.5 py-0.5 rounded text-xs font-mono uppercase bg-primary/10 text-primary">
                            System
                          </span>
                        )}
                        <VisibilityIcon aria-hidden="true" className="size-4 text-muted-foreground" />
                        <span className="sr-only">{template.visibility}</span>
                      </div>
                    </div>

                    {/* Title */}
                    <h4 className="font-heading text-base font-medium text-foreground mb-1">
                      {template.title}
                    </h4>

                    {/* Description */}
                    {template.description && (
                      <p className="text-sm text-muted-foreground mb-3 line-clamp-2">
                        {template.description}
                      </p>
                    )}

                    {/* Steps indicator */}
                    <div className="flex flex-wrap items-center gap-1.5 mt-auto">
                      <span className="px-1.5 py-0.5 rounded text-xs font-mono bg-muted text-muted-foreground uppercase">
                        {modeLabel}
                      </span>
                      {templateVersion ? (
                        <span className="px-1.5 py-0.5 rounded text-xs font-mono bg-muted text-muted-foreground">
                          v{templateVersion}
                        </span>
                      ) : null}
                      <span className="text-xs font-medium text-muted-foreground">
                        {template.estimated_steps || steps.length} steps
                      </span>
                      {steps.length > 0 && steps.length <= 4 && (
                        <div className="flex items-center gap-1 overflow-hidden">
                          {steps.slice(0, 4).map((step) => (
                            <span
                              key={step.id}
                              className="px-1.5 py-0.5 rounded text-xs font-mono bg-muted text-muted-foreground truncate max-w-[60px]"
                            >
                              {step.title}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}

      {/* Helper text */}
      <p className="text-center font-mono text-xs text-muted-foreground pt-4 border-t border-border">
        An encounter will be automatically created when you complete the note
      </p>
    </div>
  );
};

export default NoteTypeSelector;
export { NoteTypeSelector };
