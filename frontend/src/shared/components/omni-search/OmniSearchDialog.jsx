import * as React from 'react'
import { useNavigate } from 'react-router-dom'
import FileText from 'lucide-react/dist/esm/icons/file-text.js'
import Sparkles from 'lucide-react/dist/esm/icons/sparkles.js'
import ShieldCheck from 'lucide-react/dist/esm/icons/shield-check.js'
import ShieldAlert from 'lucide-react/dist/esm/icons/shield-alert.js'
import ShieldX from 'lucide-react/dist/esm/icons/shield-x.js'
import Building2 from 'lucide-react/dist/esm/icons/building-2.js'
import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js'
import CalendarClock from 'lucide-react/dist/esm/icons/calendar-clock.js'
import BedDouble from 'lucide-react/dist/esm/icons/bed-double.js'
import IdCard from 'lucide-react/dist/esm/icons/id-card.js'
import FlaskConical from 'lucide-react/dist/esm/icons/flask-conical.js'
import ReceiptText from 'lucide-react/dist/esm/icons/receipt-text.js'
import Boxes from 'lucide-react/dist/esm/icons/boxes.js'
import RouteIcon from 'lucide-react/dist/esm/icons/route.js'
import GitPullRequestArrow from 'lucide-react/dist/esm/icons/git-pull-request-arrow.js'

import {
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useAuth } from '@/lib/auth'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { cn } from '@/lib/utils'
import { useSystemCapabilities } from '@/hooks/useSystemQueries'
import { ROLE_GROUPS, ROLES } from '@/shared/constants/roles'
import { canAccessPath } from '@/shared/lib/workspaceAccess'
import {
  buildOmniTargetHref,
  formatIntentLabel,
  useOmniExecutePreview,
  useOmniIntentPreview,
} from '@/shared/hooks/useOmniIntentPreview'
import { useOmniSearchResults } from '@/shared/hooks/useOmniSearchResults'
import { toast } from 'sonner'

import { useOmniSearch } from './OmniSearchContext'
import { availablePages } from './pageIndex'
import { indexPages, findPages } from './localSearch'
import { allowedRecordTypes, parseQuery, searchScopes, suggestedScopes } from './searchScopes'
import { recordResults } from './recordResults'
import { PatientResults } from './PatientResults'

const DRAFT_QUERY_TTL_MS = 10 * 60 * 1000
const REMOTE_SEARCH_MIN_MS = 200
const REMOTE_SEARCH_MAX_MS = 300
const COMMAND_ITEM_CLASSNAME = 'cursor-pointer gap-3 px-3 py-2'
const RECORD_ICONS = {
  wards: Building2, encounters: Stethoscope, appointments: CalendarClock, admissions: BedDouble,
  visits: RouteIcon, clinics: Building2, staff: IdCard, laboratory: FlaskConical,
  inventory: Boxes, billing: ReceiptText, referrals: GitPullRequestArrow,
}

function LeadingIcon({ Icon }) {
  return <Icon aria-hidden="true" className="mt-0.5 size-4 text-muted-foreground" />
}

const CONFIDENCE_STYLES = Object.freeze({
  normal: "badge-chronicle-emerald",
  advisory: "badge-chronicle-amber",
  needs_review: "badge-chronicle-rose",
  fallback: "badge-chronicle-rose",
})

function confidenceClass(band) {
  return CONFIDENCE_STYLES[band] || CONFIDENCE_STYLES.needs_review
}

function confidenceLabel(band) {
  if (band === 'normal') return 'Normal'
  if (band === 'advisory') return 'Advisory'
  if (band === 'fallback') return 'Fallback'
  return 'Needs Review'
}

function AiIntentPreviewGroup({ preview, onRunPreview }) {
  const {
    show,
    isLoading,
    isError,
    result,
    href,
    confidenceBand,
    isBlocked,
    isFallback,
    confirmationRequired,
    note,
    disabled,
  } = preview

  if (!show) return null

  return (
    <>
      <CommandGroup heading="AI Intent Preview">
        {isLoading && (
          <CommandItem disabled value="AI intent loading" className={COMMAND_ITEM_CLASSNAME}>
            <div className="flex min-w-0 items-start gap-3">
              <LeadingIcon Icon={Sparkles} tone="amber" />
              <span className="font-mono text-xs text-muted-foreground">
                Parsing intent…
              </span>
            </div>
          </CommandItem>
        )}

        {!isLoading && isError && (
          <CommandItem disabled value="AI intent error" className={COMMAND_ITEM_CLASSNAME}>
            <span className="font-mono text-xs text-muted-foreground">
              AI intent unavailable. Use standard search results.
            </span>
          </CommandItem>
        )}

        {!isLoading && !isError && result && (
          <CommandItem
            value="ai-intent"
            onSelect={onRunPreview}
            disabled={disabled}
            className={COMMAND_ITEM_CLASSNAME}
          >
            <div className="flex min-w-0 items-start gap-3">
              <LeadingIcon
                Icon={
                  isBlocked || isFallback
                    ? ShieldX
                    : confirmationRequired
                      ? ShieldAlert
                      : ShieldCheck
                }
                tone={isBlocked || isFallback ? 'rose' : confirmationRequired ? 'amber' : 'emerald'}
              />
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-heading text-sm font-semibold text-foreground">
                    {formatIntentLabel(result.intent_type)}
                  </span>
                  <span
                    className={cn(
                      "shrink-0 font-medium",
                      confidenceClass(confidenceBand)
                    )}
                  >
                    {confidenceLabel(confidenceBand)}
                  </span>
                </div>
                <div className="truncate font-mono text-xs text-muted-foreground">
                  {href}
                </div>
                {note && (
                  <div className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                    {note}
                  </div>
                )}
              </div>
            </div>
          </CommandItem>
        )}
      </CommandGroup>
    </>
  )
}

function OmniSearchConfirmationDialog({
  open,
  pendingExecution,
  onOpenChange,
  onCancel,
  onConfirm,
  onCloseAutoFocus,
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-w-lg" onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle className="font-display text-xl">
            {pendingExecution?.kind === 'patient_identity' ? 'Confirm Patient Identity' : 'Confirm Sensitive Action'}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {pendingExecution?.kind === 'patient_identity'
              ? 'Verify the identifiers before opening this chart.'
              : 'AI command preview indicates this navigation requires confirmation.'}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {pendingExecution?.kind === 'patient_identity' ? (
          <div className="rounded-lg border bg-muted/40 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 break-words font-display text-lg text-foreground">
                {pendingExecution?.patient?.name || 'Patient'}
              </span>
              {pendingExecution?.actionLabel && (
                <span className="badge-chronicle-amber">
                  {pendingExecution.actionLabel}
                </span>
              )}
            </div>
            <div className="mt-2 break-words font-mono text-xs text-muted-foreground">
              {(pendingExecution?.identityParts || []).length > 0
                ? pendingExecution.identityParts.join('  ·  ')
                : 'No verified identifiers available'}
            </div>
            {pendingExecution?.duplicateCount > 1 && (
              <div className="mt-3 rounded-md border border-border/70 bg-background/70 px-3 py-2 text-sm text-foreground">
                This name appears on {pendingExecution.duplicateCount} records. Confirm DOB and MRN before continuing.
              </div>
            )}
            {(pendingExecution?.identityWarnings || []).length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {pendingExecution.identityWarnings.map((warning) => (
                  <span
                    key={`confirm:${warning}`}
                    className={cn(
                      "font-medium",
                      warning === 'Fuzzy match'
                        ? "badge-chronicle-amber"
                        : "badge-chronicle-rose"
                    )}
                  >
                    {warning}
                  </span>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-lg border bg-muted/40 p-4">
            <div className="flex items-center gap-2 text-sm">
              <span
                className={cn(
                  "font-medium",
                  confidenceClass(pendingExecution?.confidenceBand)
                )}
              >
                {confidenceLabel(pendingExecution?.confidenceBand)}
              </span>
              <span className="font-heading font-semibold text-foreground">
                {formatIntentLabel(pendingExecution?.intent?.intent_type)}
              </span>
            </div>
            <div className="mt-2 font-mono text-xs text-muted-foreground">
              {pendingExecution?.href}
            </div>
            {(pendingExecution?.preview?.denial_reasons || []).length > 0 && (
              <div className="mt-2 rounded-md border border-[var(--chronicle-rose-border)] bg-[var(--chronicle-rose-bg)] p-2 text-sm text-[var(--chronicle-rose-foreground)]">
                {(pendingExecution?.preview?.denial_reasons || [])[0]}
              </div>
            )}
          </div>
        )}

        <AlertDialogFooter>
          <AlertDialogCancel onClick={onCancel}>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>
            Continue
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function useSearchPreview({ scope, enabled, serverQuery, onSelectAndClose, confirm }) {
  const intent = useOmniIntentPreview({ scope, open: enabled, query: serverQuery, enabled })
  const executePreviewMutation = useOmniExecutePreview()
  const aiIntentData = enabled && intent.isSuccess ? intent.data : null
  const aiIntentResult = aiIntentData?.result
  const aiIntentPreview = aiIntentResult?.preview
  const aiIntentBand = aiIntentData?.confidence_band || 'needs_review'
  const aiIntentFallback = Boolean(aiIntentResult?.fallback_to_legacy)
  const aiIntentBlocked = aiIntentPreview?.allowed === false
  const confirmationRequired = Boolean(aiIntentResult?.requires_confirmation)
  const current = React.useRef(null)
  React.useLayoutEffect(() => {
    current.current = enabled ? { data: aiIntentData } : null
    return () => { current.current = null }
  }, [enabled, aiIntentData, serverQuery])

  const handleRunAiPreview = React.useCallback(async () => {
    const request = current.current
    if (!aiIntentData || request?.data !== aiIntentData) return
    if (aiIntentFallback) {
      toast.info('Low-confidence intent. Use standard results.')
      return
    }
    if (aiIntentBlocked) {
      const reason = aiIntentPreview?.denial_reasons?.[0] || 'Action is not permitted.'
      toast.error(reason)
      return
    }

    const intentPayload = aiIntentResult
      ? {
          intent_type: aiIntentResult.intent_type,
          entities: aiIntentResult.entities || {},
          target_route: aiIntentResult.target_route || {},
          normalized_query: aiIntentResult.normalized_query || serverQuery,
          requires_confirmation: aiIntentResult.requires_confirmation,
          fallback_to_legacy: aiIntentResult.fallback_to_legacy,
          confidence: aiIntentData?.confidence,
        }
      : undefined

    try {
      const previewEnvelope = await executePreviewMutation.mutateAsync({
        text: serverQuery,
        intent: intentPayload,
      })
      if (current.current !== request) return
      const previewIntent = previewEnvelope?.result?.intent || {}
      const previewDecision = previewEnvelope?.result?.preview || {}
      const href = buildOmniTargetHref(previewIntent.target_route)

      if (!previewDecision.allowed) {
        const reason = previewDecision?.denial_reasons?.[0] || 'Action is not permitted.'
        toast.error(reason)
        return
      }

      if (previewDecision.requires_confirmation || previewIntent.requires_confirmation) {
        confirm({
          href,
          intent: previewIntent,
          preview: previewDecision,
          confidenceBand: previewEnvelope?.confidence_band || aiIntentBand,
        })
        return
      }

      onSelectAndClose(href)
    } catch (error) {
      if (current.current !== request) return
      toast.error(error?.message || 'Unable to preview AI command.')
    }
  }, [
    aiIntentBand,
    aiIntentBlocked,
    aiIntentData,
    aiIntentFallback,
    aiIntentPreview?.denial_reasons,
    aiIntentResult,
    executePreviewMutation,
    onSelectAndClose,
    serverQuery,
    confirm,
  ])

  let note = null
  if (aiIntentFallback) note = 'Low confidence. Use standard results.'
  else if (aiIntentBlocked) note = aiIntentPreview?.denial_reasons?.[0] || 'Action is not permitted.'
  else if (confirmationRequired) note = 'Confirmation required before navigation.'

  return {
    onRunPreview: handleRunAiPreview,
    preview: {
      show: enabled && (intent.isLoading || intent.isError || Boolean(aiIntentResult)),
      isLoading: intent.isLoading,
      isError: intent.isError,
      result: aiIntentResult,
      href: buildOmniTargetHref(aiIntentResult?.target_route),
      confidenceBand: aiIntentBand,
      isBlocked: aiIntentBlocked,
      isFallback: aiIntentFallback,
      disabled: aiIntentFallback || aiIntentBlocked || executePreviewMutation.isPending,
      confirmationRequired,
      note,
    },
  }
}

function PageResults({ pages, heading, onSelect }) {
  if (!pages.length) return null
  return (
    <CommandGroup heading={heading}>
      {pages.map(page => (
        <CommandItem
          key={page.path}
          value={'page:' + page.path}
          onSelect={() => onSelect(page.path)}
          className={COMMAND_ITEM_CLASSNAME}
        >
          <LeadingIcon Icon={page.action ? RouteIcon : FileText} />
          <span className="min-w-0 break-words font-medium">{page.action ? page.label : page.title || page.label}</span>
          <span className="ml-auto max-w-[42%] truncate text-xs text-muted-foreground" title={page.path}>{page.path}</span>
        </CommandItem>
      ))}
    </CommandGroup>
  )
}

function RecordGroup({ group, action, onSelect, onConfirm }) {
  const { id, heading, rows } = group
  const Icon = RECORD_ICONS[id]
  return (
    <CommandGroup heading={heading}>
      {id === 'patients' ? (
        <PatientResults rows={rows} action={action} onSelect={onSelect} onConfirm={onConfirm} />
      ) : rows.map(({ item, href, title, description }) => (
        <CommandItem
          key={item.id}
          value={id + ':' + item.id}
          onSelect={() => onSelect(href)}
          className={COMMAND_ITEM_CLASSNAME}
        >
          <LeadingIcon Icon={Icon} />
          <span className="min-w-0 flex-1">
            <span className="block break-words font-medium">{title}</span>
            {description && <span className="block break-words text-xs text-muted-foreground">{description}</span>}
          </span>
          {item.status_label && item.status_label !== description && (
            <span className="max-w-[32%] break-words text-xs text-muted-foreground">{item.status_label}</span>
          )}
        </CommandItem>
      ))}
    </CommandGroup>
  )
}

function ScopeSuggestions({ scopes, onChoose }) {
  return (
    <CommandGroup heading="Search shortcuts">
      {scopes.map(scope => (
        <CommandItem
          key={scope.id}
          value={'scope:' + scope.id}
          onSelect={() => onChoose(scope, '')}
          className={COMMAND_ITEM_CLASSNAME}
        >
          <span>{scope.label}</span>
          <kbd className="ml-auto text-xs text-muted-foreground">{scope.prefix}</kbd>
        </CommandItem>
      ))}
    </CommandGroup>
  )
}

function SearchFooter({ parsed, scopes, onChoose, onShortcuts }) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-t bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
      <select
        aria-label="Search in"
        value={parsed.scope.id}
        className="h-9 min-w-0 max-w-[58%] rounded-md border bg-card px-2 font-medium text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:h-8"
        onKeyDown={event => event.stopPropagation()}
        onChange={event => onChoose(scopes.find(scope => scope.id === event.target.value))}
      >
        {parsed.mode === 'shortcuts' && <option value="shortcuts">Shortcuts</option>}
        {parsed.staffDisabled && <option disabled value="staff">Staff</option>}
        {parsed.unavailable && !parsed.staffDisabled && <option disabled value={parsed.scope.id}>Unavailable</option>}
        {scopes.map(scope => (
          <option key={scope.id} value={scope.id}>
            {scope.label}{scope.prefix && '  ·  ' + scope.prefix}
          </option>
        ))}
      </select>
      <div className="flex items-center gap-3 [&_kbd]:rounded [&_kbd]:border [&_kbd]:bg-card [&_kbd]:px-1 [&_kbd]:py-0.5 [&_kbd]:font-sans">
        <span className="hidden sm:inline"><kbd>↑ ↓</kbd> Move</span>
        <span className="hidden sm:inline"><kbd>Alt ↑ ↓</kbd> Group</span>
        <span className="hidden sm:inline"><kbd>Enter</kbd> Open</span>
        <span className="hidden sm:inline"><kbd>Esc</kbd> Close</span>
        <button
          type="button"
          className="h-9 whitespace-nowrap rounded px-1 text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring sm:h-8"
          onKeyDown={event => event.stopPropagation()}
          onClick={onShortcuts}
        >
          {parsed.mode === 'shortcuts' ? 'Back to search' : <><kbd>?</kbd> Shortcuts</>}
        </button>
      </div>
    </div>
  )
}

function searchStatus({ parsed, search, hasResults, tooLong, facilityCode }) {
  if (parsed.staffDisabled) return 'Staff search is unavailable for this account.'
  if (parsed.unavailable) return 'This search is unavailable. Choose a different category.'
  if (tooLong) return 'Use up to 120 characters.'
  if (parsed.mode === 'shortcuts') return hasResults ? null : 'No matching shortcuts'
  if (parsed.mode === 'pages') return hasResults ? null : 'No matching pages'
  if (!facilityCode) return 'Facility unavailable. Sign in again to search records.'
  if (search.isError) return 'Could not load records.'
  if (search.isLoading) return parsed.effectiveQuery ? 'Searching…' : 'Loading recent patients…'
  const incomplete = parsed.effectiveQuery && search.data?.index_status?.some(index =>
    (!parsed.types || parsed.types.includes(index.resource_type)) &&
    ['rebuilding', 'failed', 'stale'].includes(index.status))
  if (incomplete) return 'Some records may be missing or out of date.'
  if (hasResults) return null
  if (parsed.effectiveQuery.length < 2) {
    if (parsed.mode === 'patients' || parsed.mode === 'patient_action') {
      return 'Type at least 2 characters of a patient name or MRN.'
    }
    return 'Type at least 2 characters to search ' + (parsed.mode === 'all' ? 'records' : parsed.scope.label.toLowerCase()) + '.'
  }
  return 'No results found. Check the spelling or try a shorter search.'
}

function useSearchModel({ open, scope, recentPages, raw, delay }) {
  const { user, facilityCode } = useAuth()
  const role = user?.role
  const isAdmin = role === ROLES.ADMIN
  const isClinical = ROLE_GROUPS.CLINICAL.includes(role)
  const { data: capabilities } = useSystemCapabilities({ enabled: Boolean(user && open) })
  const sessionFeatures = user?.accessContext?.features
  const scopes = React.useMemo(() => searchScopes({
    user, isAdmin, isClinical,
    sessionFeatures: isRustV2ApiMode() ? (Array.isArray(sessionFeatures) ? sessionFeatures : []) : undefined,
    deploymentFeatures: capabilities?.features,
  }), [user, isAdmin, isClinical, sessionFeatures, capabilities?.features])
  const parsed = React.useMemo(() => parseQuery(raw, { isAdmin, isClinical, scopes }), [raw, isAdmin, isClinical, scopes])
  const { mode, effectiveQuery: q, types } = parsed
  const index = React.useMemo(() => indexPages(availablePages(user, capabilities?.features)), [user, capabilities?.features])
  const hasQuery = Boolean(raw.trim())
  const tooLong = q.length > 120 && Array.from(q).length > 120
  const pages = React.useMemo(() => {
    if (!open || tooLong || (mode !== 'all' && mode !== 'pages')) return []
    if (hasQuery) return findPages(index, q, mode === 'pages')
    const allowed = new Map(index.map(({ page }) => [page.path, page]))
    return recentPages.map(page => allowed.get(page.path)).filter(Boolean)
  }, [index, q, mode, recentPages, hasQuery, tooLong, open])

  const recents = !q && scopes.some(item => item.id === 'patients') && (mode === 'all' || mode === 'patients' || mode === 'patient_action')
  // An empty type list means every group on the Rust API. Never dispatch
  // that fallback for a pages-only account or a departmental workspace.
  const requestedTypes = isRustV2ApiMode()
    ? (recents ? ['patients'] : types || allowedRecordTypes(scopes))
    : (recents ? null : types)
  const search = useOmniSearchResults({
    enabled: open && Boolean(facilityCode) && requestedTypes?.length !== 0 && mode !== 'pages' && mode !== 'shortcuts' && !parsed.unavailable && !tooLong && (recents || q.length >= 2),
    scope, q, delay,
    types: requestedTypes,
    limit: !recents && types ? 25 : 8,
  })
  const groups = React.useMemo(() =>
    recordResults(search.data?.groups, parsed, {
      role, scopes, canOpenEncounterWorkspace: canAccessPath(user, '/encounters/:id/workspace'),
      patientSurface: isRustV2ApiMode() && (canAccessPath(user, '/patients/:id/chronicle') ? 'chronicle' : 'profile'),
    }), [search.data, parsed, role, scopes, user])
  const suggestions = React.useMemo(() => suggestedScopes(scopes, parsed, isClinical), [scopes, parsed, isClinical])
  const status = searchStatus({
    parsed, search, tooLong, facilityCode,
    hasResults: pages.length + groups.length + suggestions.length > 0,
  })
  const aiEnabled = capabilities?.features?.ai_omni_nl === true && search.ready && mode === 'all' && q.length >= 2
  const retry = search.isError ? search.retry : null
  return { parsed, pages, groups, scopes, suggestions, hasQuery, status, aiEnabled, retry }
}

const emptyDraft = { raw: '', delay: 0, ts: 0 }

export function OmniSearchDialog() {
  const navigate = useNavigate()
  const inputRef = React.useRef(null)
  const listRef = React.useRef(null)
  const { open, setOpen, scope, recentPages, returnFocus } = useOmniSearch()
  const [draft, setDraft] = React.useState(emptyDraft)
  const [pending, setPending] = React.useState(null)
  const { raw, delay } = draft
  const model = useSearchModel({ open, scope, recentPages, raw, delay })
  const { parsed, pages, groups, scopes, suggestions, hasQuery, status, aiEnabled } = model

  React.useEffect(() => {
    if (open || !draft.ts) return
    const remaining = DRAFT_QUERY_TTL_MS - (Date.now() - draft.ts)
    const timer = window.setTimeout(() => setDraft(emptyDraft), Math.max(0, remaining))
    return () => window.clearTimeout(timer)
  }, [draft.ts, open])

  const select = React.useCallback(href => {
    setPending(null)
    setDraft(emptyDraft)
    setOpen(false)
    navigate(href)
  }, [navigate, setOpen])
  const confirm = React.useCallback(execution => {
    setOpen(false)
    setPending(execution)
  }, [setOpen])
  const ai = useSearchPreview({ scope, enabled: aiEnabled, serverQuery: parsed.effectiveQuery, onSelectAndClose: select, confirm })

  function changeQuery(value, previous = draft.previous) {
    // Only remote searches wait. Local commands still use the current draft.
    const typing = value.startsWith(raw) && value.length === raw.length + 1
    const ts = Date.now()
    const delay = typing
      ? Math.min(REMOTE_SEARCH_MAX_MS, Math.max(REMOTE_SEARCH_MIN_MS, ts - draft.ts + 24))
      : REMOTE_SEARCH_MIN_MS
    setDraft({
      raw: value, delay, ts,
      previous: value.trimStart().startsWith('?') ? previous : undefined,
    })
    if (listRef.current) listRef.current.scrollTop = 0
  }

  function restoreFocus(event) {
    event.preventDefault()
    if (returnFocus.current?.isConnected) returnFocus.current.focus()
  }

  function toggleShortcuts() {
    if (parsed.mode === 'shortcuts') changeQuery(draft.previous?.raw || '')
    else changeQuery('?', { raw, term: parsed.effectiveQuery })
    inputRef.current?.focus()
  }

  function chooseScope(next, term = parsed.effectiveQuery) {
    const query = parsed.mode === 'shortcuts' ? draft.previous?.term || '' : term
    changeQuery((next.prefix ? next.prefix + ' ' : '') + query)
    inputRef.current?.focus()
  }

  return (
    <>
      <CommandDialog
        open={open && !pending}
        onOpenChange={setOpen}
        title="Omni Search"
        description="Search pages, actions and records. Use arrow keys to move and Enter to open."
        contentClassName="top-[10dvh] max-h-[82dvh] translate-y-0 gap-0 rounded-2xl sm:max-w-2xl"
        contentProps={{
          onOpenAutoFocus: event => {
            event.preventDefault()
            inputRef.current?.focus()
            inputRef.current?.select()
          },
          onCloseAutoFocus: pending ? event => event.preventDefault() : restoreFocus,
        }}
        commandProps={{ label: 'Search pages, actions and records', shouldFilter: false, vimBindings: false, loop: true }}
        commandClassName={cn(
          'bg-card font-heading text-foreground',
          '[&_[data-slot=command-input-wrapper]]:h-14 [&_[data-slot=command-input-wrapper]]:shrink-0 [&_[data-slot=command-input-wrapper]]:pl-4 [&_[data-slot=command-input-wrapper]]:pr-11',
          '[&_[data-slot=command-input]]:text-base [&_[cmdk-group-heading]]:font-semibold',
          '[&_[cmdk-item]]:min-h-10 [&_[cmdk-item]]:rounded-lg [&_[cmdk-item][data-selected=true]]:bg-secondary [&_[cmdk-item][data-selected=true]]:text-secondary-foreground'
        )}
      >
        <CommandInput
          ref={inputRef}
          placeholder="Type a command or search..."
          value={raw}
          onValueChange={changeQuery}
        />
        <CommandList ref={listRef} className="chronicle-scrollbar max-h-[min(28rem,calc(82dvh-7rem))] py-1">
          {hasQuery && <PageResults heading={parsed.mode === 'pages' ? 'Pages' : 'Pages and actions'} pages={pages} onSelect={select} />}
          {hasQuery && suggestions.length > 0 && <ScopeSuggestions scopes={suggestions} onChoose={chooseScope} />}
          {groups.map(group => (
            <RecordGroup key={group.id} group={group} action={parsed.patientAction} onSelect={select} onConfirm={confirm} />
          ))}
          {!hasQuery && <PageResults heading="Recent Pages" pages={pages} onSelect={select} />}
          {!hasQuery && <ScopeSuggestions scopes={suggestions} onChoose={chooseScope} />}
          <AiIntentPreviewGroup {...ai} />
          {status && <div role="status" className="px-5 py-4 text-sm text-muted-foreground">{status}</div>}
          {model.retry && (
            <CommandItem value="retry" className={COMMAND_ITEM_CLASSNAME} onSelect={() => model.retry()}>
              Retry search
            </CommandItem>
          )}
        </CommandList>
        <SearchFooter parsed={parsed} scopes={scopes} onChoose={chooseScope} onShortcuts={toggleShortcuts} />
      </CommandDialog>

      <OmniSearchConfirmationDialog
        open={Boolean(pending)}
        pendingExecution={pending}
        onCloseAutoFocus={restoreFocus}
        onOpenChange={next => { if (!next) setPending(null) }}
        onCancel={() => setPending(null)}
        onConfirm={() => select(pending.href)}
      />
    </>
  )
}
