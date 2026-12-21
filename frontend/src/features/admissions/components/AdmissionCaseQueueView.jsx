import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js'
import { useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import format from 'date-fns/format'

import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { PageShell } from '@/shared/components/page/PageShell'
import { PageHeader } from '@/shared/components/page/PageHeader'
import { PageState } from '@/shared/components/page/PageState'
import { usePageMeta } from '@/shared/hooks/usePageMeta'
import { useAdmissionCases } from '@/features/admissions/hooks/useAdmissionCaseQueries'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { AdmissionStatusBadge } from '@/features/admissions/components/AdmissionStatusBadge'

function formatDateTime(value) {
  if (!value) {
    return 'Not set'
  }
  try {
    return format(new Date(value), 'dd MMM yyyy, HH:mm')
  } catch {
    return 'Not set'
  }
}

function scopeConfig(scope) {
  switch (scope) {
    case 'billing':
      return {
        title: 'Billing Admission Queue',
        description: 'Admissions that still need financial clearance before ward activation.',
      }
    case 'nursing':
      return {
        title: 'Nursing Admission Queue',
        description: 'Admissions ready for activation or waiting for intake completion.',
      }
    default:
      return {
        title: 'Admission Requests',
        description: 'Recent admission requests, active stays and closed cases.',
      }
  }
}

function caseMatchesScope(scope, admissionCase) {
  const blockers = admissionCase.blockers || []
  if (scope === 'billing') {
    return blockers.some((task) => task.task_type === 'financial_clearance' && task.status === 'pending')
  }
  if (scope === 'nursing') {
    return admissionCase.status === 'ready_for_activation' || admissionCase.status === 'intake_in_progress'
  }
  return true
}

export function AdmissionCaseQueueView({ scope = 'general' }) {
  const navigate = useNavigate()
  const rustV2Mode = isRustV2ApiMode()
  const { title, description } = scopeConfig(scope)
  const missingClearanceData = rustV2Mode && scope === 'billing'
  const { data: cases = [], isLoading, error, refetch } = useAdmissionCases()

  const visibleCases = useMemo(
    () => cases.filter((admissionCase) => caseMatchesScope(scope, admissionCase)),
    [cases, scope]
  )

  const pageMeta = usePageMeta({
    title: `${title} | Hospital Management System`,
    breadcrumbs: [
      { label: 'Admissions', path: '/admissions/requests' },
      { label: title },
    ],
  })

  if (isLoading) {
    return (
      <PageState variant="loading">
        {pageMeta}
      </PageState>
    )
  }

  if (error) {
    return (
      <>
        {pageMeta}
        <PageState
          variant="error"
          title="Unable to load admission cases"
          description={error.message || 'Please try again.'}
          action={<Button variant="outline" onClick={() => refetch()}>Retry</Button>}
        />
      </>
    )
  }

  return (
    <PageShell>
      {pageMeta}
      <PageHeader
        title={title}
        description={missingClearanceData ? description : `${description} ${visibleCases.length} ${visibleCases.length === 1 ? 'case' : 'cases'} shown.`}
        actions={(
          <Button onClick={() => navigate('/admissions/new')}>
            Start Admission
          </Button>
        )}
      />

      <div className="p-3 sm:p-4">
        {visibleCases.length === 0 ? (
          <PageState
            variant="empty"
            title={missingClearanceData ? 'Admission clearance status unavailable' : 'No admission cases'}
            description={missingClearanceData ? 'The admission list does not include financial clearance tasks.' : 'No cases match this view.'}
            fullHeight={false}
          />
        ) : (
          <Card className="@container gap-0 py-0">
            <ul aria-label="Admission cases" className="divide-y divide-border">
              {visibleCases.map((admissionCase) => (
                <AdmissionCaseRow
                  key={admissionCase.id}
                  admissionCase={admissionCase}
                  rustV2Mode={rustV2Mode}
                  navigate={navigate}
                />
              ))}
            </ul>
          </Card>
        )}
      </div>
    </PageShell>
  )
}

function AdmissionCaseRow({ admissionCase, rustV2Mode, navigate }) {
  const dates = [
    ['Requested', admissionCase.requested_at],
    ...(rustV2Mode
      ? [['Admitted', admissionCase.admitted_at], ['Discharged', admissionCase.discharged_at]]
      : [['Activation ready', admissionCase.ready_for_activation_at]]),
  ]
  const name = admissionCase.patient_name || 'Unknown patient'
  const mrn = admissionCase.medical_record_number
  return (
    <li className="grid min-w-0 items-center gap-x-5 gap-y-2 px-4 py-3 @lg:grid-cols-[minmax(0,1fr)_auto] @3xl:grid-cols-[minmax(0,1fr)_auto_auto]">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="font-heading text-base font-semibold [overflow-wrap:anywhere]">{name}</h2>
          <AdmissionStatusBadge status={admissionCase.status} />
          {admissionCase.active_reservation && <Badge variant="outline">Bed Reserved</Badge>}
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-sm text-muted-foreground [overflow-wrap:anywhere]">
          <span className="font-mono">MRN {mrn || 'Unknown'}</span>
          <span>{admissionCase.requested_bed_label || admissionCase.requested_ward_name || 'No placement recorded'}</span>
        </div>
      </div>
      <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 text-sm @lg:col-start-1 @3xl:col-auto">
        {dates.filter(([, value]) => value).map(([label, value]) => (
          <div className="contents" key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="tabular-nums">{formatDateTime(value)}</dd>
          </div>
        ))}
        {!rustV2Mode && (
          <>
            <dt className="text-muted-foreground">Source</dt>
            <dd className="capitalize">{(admissionCase.admission_source || 'Not recorded').replaceAll('_', ' ')}</dd>
            <dt className="text-muted-foreground">Pending blockers</dt>
            <dd>{(admissionCase.blockers || []).filter((task) => task.status === 'pending').length}</dd>
          </>
        )}
      </dl>
      <div className="flex flex-wrap items-center gap-2 @lg:col-start-2 @lg:row-span-2 @lg:row-start-1 @lg:flex-col @lg:items-stretch @3xl:col-auto @3xl:row-auto @3xl:min-w-56 @3xl:flex-row @3xl:items-center @3xl:justify-end">
        {admissionCase.admission_id && (
          <Button variant="outline" size="sm" onClick={() => navigate(`/admissions/${admissionCase.admission_id}`)}>
            Active Stay<span className="sr-only"> for {name} {mrn}</span>
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={() => navigate(`/admissions/cases/${admissionCase.id}`)}>
          Open Case<span className="sr-only"> for {name} {mrn}</span>
          <ChevronRight className="size-4" />
        </Button>
      </div>
    </li>
  )
}
